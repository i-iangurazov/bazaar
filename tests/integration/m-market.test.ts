import { createHash } from "node:crypto";
import sharp from "sharp";
import type * as ProductImageStorage from "@/server/services/productImageStorage";
import { readCatalogPhotoBytes } from "@/server/services/productImageStorage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AttributeType,
  MMarketEnvironment,
  MMarketExportJobStatus,
  MMarketLastSyncStatus,
} from "@prisma/client";

import { compareMMarketModerationCsv } from "@/lib/mMarketModeration";
import { prisma } from "@/server/db/prisma";
import { runJob } from "@/server/jobs";
import { getRedisPublisher } from "@/server/redis";
import {
  __buildMMarketExportPlanForTests,
  __resetMMarketCooldownForTests,
  previewMMarketPhotos,
  getMMarketSettings,
  listMMarketExportJobs,
  getMMarketExportJob,
  getMMarketImportReceipt,
  readMMarketImportIdentity,
  listMMarketProducts,
  requestMMarketExport as queueCatalog,
  runMMarketExportJob,
  runMMarketPreflight,
  updateMMarketBranchMappings,
  updateMMarketConnection,
  updateMMarketProductSelection,
} from "@/server/services/mMarket";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

vi.mock("@/server/services/productImageStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof ProductImageStorage>()),
  readCatalogPhotoBytes: vi.fn(async (url: string) => {
    const r = Number(url.match(/test-(\d)/)?.[1] ?? 0) * 55;
    return sharp({
      create: { width: 20, height: 10, channels: 3, background: { r, g: 80, b: 120 } },
    })
      .png()
      .toBuffer();
  }),
  uploadProductImageBuffer: vi.fn(
    async ({ buffer, productId }: { buffer: Buffer; productId?: string }) => {
      expect(productId).toBe("mmarket-v1");
      const { width, height, format } = await sharp(buffer).metadata();
      expect({ width, height, format }).toEqual({ width: 1200, height: 1200, format: "jpeg" });
      return {
        url:
          "https://media.example.com/" + createHash("sha256").update(buffer).digest("hex") + ".jpg",
        managed: true,
      };
    },
  ),
}));

const describeDb = shouldRunDbTests ? describe : describe.skip;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not reached");
};

import { createDrafts, readDraft, editDraft } from "@/server/services/mMarketDrafts";
const firstSnapshot = () => ({
  capturedAt: new Date().toISOString(),
  complete: true as const,
  rows: [],
});
const requestMMarketExport = async (input: Parameters<typeof queueCatalog>[0]) => {
  const snapshot = input.snapshot ?? firstSnapshot();
  const plan = await __buildMMarketExportPlanForTests(
    input.organizationId,
    input.mode,
    input.storeId,
    snapshot,
  );
  return queueCatalog({ ...input, snapshot, fingerprint: plan.preflight.fingerprint });
};
const prepareReadyMMarketData = async () => {
  const { org, store, product, adminUser, supplier, baseUnit } = await seedBase();

  await prisma.product.update({
    where: { id: product.id },
    data: {
      name: "Smartphone Basic",
      category: "Phones",
      basePriceKgs: 1200,
      description:
        "Надежный смартфон для ежедневного использования с хорошей автономностью, стабильной связью, ярким экраном, прочным корпусом и понятным интерфейсом для повседневных задач.",
      photoUrl: "https://cdn.example.com/images/test-1.jpg",
    },
  });

  await prisma.productImage.createMany({
    data: [
      {
        organizationId: org.id,
        productId: product.id,
        url: "https://cdn.example.com/images/test-2.jpg",
        position: 0,
      },
      {
        organizationId: org.id,
        productId: product.id,
        url: "https://cdn.example.com/images/test-3.png",
        position: 1,
      },
    ],
  });

  await prisma.inventorySnapshot.create({
    data: {
      storeId: store.id,
      productId: product.id,
      variantKey: "BASE",
      onHand: 5,
      onOrder: 0,
      allowNegativeStock: store.allowNegativeStock,
    },
  });

  const variant = await prisma.productVariant.create({
    data: {
      productId: product.id,
      name: "Base",
      attributes: {},
      isActive: true,
    },
  });

  await prisma.attributeDefinition.create({
    data: {
      organizationId: org.id,
      key: "material",
      labelRu: "Материал",
      labelKg: "Материал",
      type: AttributeType.TEXT,
      required: true,
      isActive: true,
    },
  });

  await prisma.categoryAttributeTemplate.create({
    data: {
      organizationId: org.id,
      category: "Phones",
      attributeKey: "material",
      order: 0,
    },
  });

  await prisma.variantAttributeValue.create({
    data: {
      organizationId: org.id,
      productId: product.id,
      variantId: variant.id,
      key: "material",
      value: "metal",
    },
  });

  await updateMMarketConnection({
    organizationId: org.id,
    actorId: adminUser.id,
    requestId: "test-connection",
    environment: MMarketEnvironment.DEV,
    apiToken: "local-token",
  });

  await updateMMarketBranchMappings({
    organizationId: org.id,
    actorId: adminUser.id,
    requestId: "test-mappings",
    mappings: [{ storeId: store.id, mmarketBranchId: "branch-main" }],
  });

  await updateMMarketProductSelection({
    organizationId: org.id,
    actorId: adminUser.id,
    requestId: "test-selection",
    productIds: [product.id],
    included: true,
  });

  const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
  await createDrafts(scope, [product.id]);
  const draft = await readDraft(scope, product.id);
  const content = {
    category: "Фонари",
    description: "Этот тестовый карманный фонарь имеет очень прочный металлический корпус.",
    type: "фонарь",
    color: "серый",
    model: "ABC",
    manufacturer: "Test Factory",
  };
  await editDraft(scope, {
    productId: product.id,
    hash: draft.hash,
    revision: draft.revision,
    categoryId: 4273,
    content,
  });
  return { org, store, product, adminUser, supplier, baseUnit, scope, content };
};

describeDb("m-market integration", () => {
  beforeEach(async () => {
    await resetDatabase();
    __resetMMarketCooldownForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("blocks products when direct images are missing or use non-direct extensions", async () => {
    const { org, product } = await prepareReadyMMarketData();

    await prisma.product.update({
      where: { id: product.id },
      data: { photoUrl: null },
    });
    await prisma.productImage.deleteMany({ where: { productId: product.id } });

    const tooFewImages = await runMMarketPreflight(org.id);
    const tooFewFailure = tooFewImages.failedProducts.find((row) => row.sku === product.sku);

    expect(tooFewImages.canExport).toBe(false);
    expect(tooFewFailure?.issues).toContain("INVALID_IMAGES_COUNT");

    await prisma.product.update({
      where: { id: product.id },
      data: { photoUrl: "https://cdn.example.com/images/test-4.gif" },
    });

    const badExtension = await runMMarketPreflight(org.id);
    const badExtensionFailure = badExtension.failedProducts.find((row) => row.sku === product.sku);

    expect(badExtension.canExport).toBe(false);
    expect(badExtensionFailure?.issues).toContain("NON_DIRECT_IMAGE_URL");
  });

  it("defaults products to excluded until the user includes them", async () => {
    const { org, product } = await seedBase();

    await prisma.product.update({
      where: { id: product.id },
      data: { photoUrl: "https://cdn.example.com/images/default-excluded.jpg" },
    });

    const list = await listMMarketProducts({
      organizationId: org.id,
      page: 1,
      pageSize: 25,
    });

    expect(list.items.find((row) => row.id === product.id)?.included).toBe(false);
    expect(list.items.find((row) => row.id === product.id)?.exportStatus).toBe("EXCLUDED");
    expect(list.summary.includedProducts).toBe(0);
    expect(list.summary.excludedProducts).toBe(1);
  });

  it("treats legacy backfilled inclusions as excluded until the first explicit selection", async () => {
    const { org, store, product, adminUser, supplier, baseUnit } = await seedBase();

    await prisma.product.update({
      where: { id: product.id },
      data: { photoUrl: "https://cdn.example.com/images/first-product.jpg" },
    });

    const secondProduct = await prisma.product.create({
      data: {
        organizationId: org.id,
        supplierId: supplier.id,
        sku: "TEST-2",
        name: "Second Product",
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
        photoUrl: "https://cdn.example.com/images/second-product.jpg",
      },
    });
    await prisma.storeProduct.create({
      data: {
        organizationId: org.id,
        storeId: store.id,
        productId: secondProduct.id,
        isActive: true,
      },
    });
    await updateMMarketBranchMappings({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "legacy-selection-mapping",
      mappings: [{ storeId: store.id, mmarketBranchId: "branch-main" }],
    });

    await prisma.mMarketIncludedProduct.createMany({
      data: [
        { orgId: org.id, productId: product.id },
        { orgId: org.id, productId: secondProduct.id },
      ],
    });

    const initialList = await listMMarketProducts({
      organizationId: org.id,
      page: 1,
      pageSize: 25,
    });
    const initialPreflight = await runMMarketPreflight(org.id);

    expect(initialList.summary.includedProducts).toBe(0);
    expect(initialList.summary.excludedProducts).toBe(2);
    expect(initialList.items.every((row) => !row.included)).toBe(true);
    expect(initialList.items.every((row) => row.exportStatus === "EXCLUDED")).toBe(true);
    expect(initialPreflight.summary.productsConsidered).toBe(0);
    expect(initialPreflight.blockers.byCode.NO_PRODUCTS_SELECTED).toBe(1);

    await updateMMarketProductSelection({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "first-explicit-selection",
      productIds: [product.id],
      included: true,
    });

    const includedRows = await prisma.mMarketIncludedProduct.findMany({
      where: { orgId: org.id },
      orderBy: { productId: "asc" },
      select: { productId: true },
    });
    const nextList = await listMMarketProducts({
      organizationId: org.id,
      page: 1,
      pageSize: 25,
    });

    expect(includedRows).toEqual([{ productId: product.id }]);
    expect(nextList.summary.includedProducts).toBe(1);
    expect(nextList.summary.excludedProducts).toBe(1);
    expect(nextList.items.find((row) => row.id === product.id)?.included).toBe(true);
    expect(nextList.items.find((row) => row.id === product.id)?.exportStatus).toBe("INCLUDED");
    expect(nextList.items.find((row) => row.id === secondProduct.id)?.included).toBe(false);
    expect(nextList.items.find((row) => row.id === secondProduct.id)?.exportStatus).toBe(
      "EXCLUDED",
    );
  });

  it("lists only products that have at least one image", async () => {
    const { org, product, supplier, baseUnit } = await seedBase();

    await prisma.product.update({
      where: { id: product.id },
      data: {
        photoUrl: "https://cdn.example.com/images/listable-product.jpg",
        basePriceKgs: 1200,
      },
    });

    const hiddenFromList = await prisma.product.create({
      data: {
        organizationId: org.id,
        supplierId: supplier.id,
        sku: "NO-IMAGE",
        name: "No Image Product",
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
      },
    });

    const list = await listMMarketProducts({
      organizationId: org.id,
      page: 1,
      pageSize: 25,
    });

    expect(list.summary.totalProducts).toBe(1);
    expect(list.items.map((row) => row.id)).toEqual([product.id]);
    expect(list.items[0]?.imageUrl).toBe("https://cdn.example.com/images/listable-product.jpg");
    expect(list.items[0]?.exportPriceKgs).toBe(1200);
    expect(list.items.some((row) => row.id === hiddenFromList.id)).toBe(false);
  });

  it("uses independent titles, images, category and specs without mutating inventory or products", async () => {
    const { org, product, scope, content } = await prepareReadyMMarketData();
    const original = () =>
      Promise.all([
        prisma.product.findMany(),
        prisma.productImage.findMany(),
        prisma.storeProduct.findMany(),
        prisma.storePrice.findMany(),
        prisma.inventorySnapshot.findMany(),
        prisma.variantAttributeValue.findMany(),
        prisma.categoryAttributeTemplate.findMany(),
      ]);
    const before = await original();
    const d = await readDraft(scope, product.id);
    const listing = {
      listingTitle: "Фонарь ABC",
      photoUrls: ["https://cdn.example.com/listing.jpg"],
    };
    await editDraft(scope, {
      productId: product.id,
      hash: d.hash,
      revision: d.revision,
      content,
      listing,
    });
    expect((await runMMarketPreflight(org.id)).canExport).toBe(false);
    const reviewed = await readDraft(scope, product.id);
    await editDraft(scope, {
      productId: product.id,
      hash: reviewed.hash,
      revision: reviewed.revision,
      content,
      listing,
      photoVerified: true,
    });
    const plan = await __buildMMarketExportPlanForTests(org.id);
    expect(plan.payload.products[0]).toMatchObject({
      name: listing.listingTitle,
      images: listing.photoUrls,
      category: "Фонари",
      description: content.description,
      specs: { Модель: "ABC" },
      price: 1200,
    });
    expect(await original()).toEqual(before);
  });
  it("rejects altered quantities after confirmation, even while queued", async () => {
    const { org, adminUser, product } = await prepareReadyMMarketData();
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    const { job } = await requestMMarketExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "stock-moved",
    });
    await prisma.inventorySnapshot.updateMany({
      where: { productId: product.id },
      data: { onHand: 4 },
    });
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
  it("accepts one photo without padding and preserves additional images in order", async () => {
    const { org, product, store } = await prepareReadyMMarketData();
    const ready = await __buildMMarketExportPlanForTests(org.id);
    expect(ready.payload.products[0]?.images).toEqual([
      "https://cdn.example.com/images/test-1.jpg",
      "https://cdn.example.com/images/test-2.jpg",
      "https://cdn.example.com/images/test-3.png",
    ]);
    await prisma.productImage.deleteMany({ where: { productId: product.id } });
    const plan = await __buildMMarketExportPlanForTests(
      org.id,
      "ALL_INCLUDED",
      undefined,
      firstSnapshot(),
    );
    expect(plan.preflight.canExport).toBe(true);
    expect(plan.payload.products[0]?.images).toEqual(["https://cdn.example.com/images/test-1.jpg"]);
    const preview = await previewMMarketPhotos({
      organizationId: org.id,
      productId: product.id,
      storeId: store.id,
    });
    expect(preview.required).toBe(1);
    expect(preview.images).toHaveLength(1);
  });

  it("checks the marketplace description boundary at 49 and 50 characters", async () => {
    const { org, product } = await prepareReadyMMarketData();

    await prisma.mMarketDraft.updateMany({
      where: { productId: product.id },
      data: {
        description: "я".repeat(49),
      },
    });

    const preflight = await runMMarketPreflight(org.id);
    const failure = preflight.failedProducts.find((row) => row.sku === product.sku);

    expect(preflight.canExport).toBe(false);
    expect(failure?.productId).toBe(product.id);
    expect(failure?.issues).toContain("SHORT_DESCRIPTION");
    await prisma.mMarketDraft.updateMany({
      where: { productId: product.id },
      data: { description: "я".repeat(50) },
    });
    expect((await runMMarketPreflight(org.id, undefined, firstSnapshot())).canExport).toBe(true);
  });

  it("checks and exports only explicitly included products", async () => {
    const { org, store, product, supplier, baseUnit } = await prepareReadyMMarketData();

    const excludedProduct = await prisma.product.create({
      data: {
        organizationId: org.id,
        supplierId: supplier.id,
        sku: "EXCLUDED-1",
        name: "Bad",
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
      },
    });

    await prisma.inventorySnapshot.create({
      data: {
        storeId: store.id,
        productId: excludedProduct.id,
        variantKey: "BASE",
        onHand: 7,
        onOrder: 0,
        allowNegativeStock: store.allowNegativeStock,
      },
    });

    const preflight = await runMMarketPreflight(org.id);
    const plan = await __buildMMarketExportPlanForTests(org.id);

    expect(preflight.summary.productsConsidered).toBe(1);
    expect(preflight.failedProducts.some((row) => row.productId === excludedProduct.id)).toBe(
      false,
    );
    expect(plan.payload.products.map((row) => row.sku)).toEqual([product.sku]);
  });

  it("omits optional null fields in generated export payload", async () => {
    const { org } = await prepareReadyMMarketData();

    const plan = await __buildMMarketExportPlanForTests(
      org.id,
      "ALL_INCLUDED",
      undefined,
      firstSnapshot(),
    );
    const firstProduct = plan.payload.products[0];

    expect(firstProduct).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(firstProduct, "discount")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(firstProduct, "similar_products_sku")).toBe(false);
  });

  it("keeps the exact base price in the export payload", async () => {
    const { org } = await prepareReadyMMarketData();

    const plan = await __buildMMarketExportPlanForTests(
      org.id,
      "ALL_INCLUDED",
      undefined,
      firstSnapshot(),
    );
    const firstProduct = plan.payload.products[0];

    expect(firstProduct?.price).toBe(1200);
  });

  it("uses the same unmodified store and retail prices in the list and outgoing payload", async () => {
    const { org, store, product } = await prepareReadyMMarketData();
    const keys = { organizationId: org.id, storeId: store.id, productId: product.id };
    const verify = async (expected: number | null) => {
      const list = await listMMarketProducts(keys);
      const plan = await __buildMMarketExportPlanForTests(org.id);
      expect(list.items.find((row) => row.id === product.id)?.exportPriceKgs).toBe(expected);
      if (expected === null) {
        expect(plan.preflight.blockers.byCode.MISSING_PRICE).toBe(1);
        expect(plan.payload.products).toEqual([]);
      } else {
        expect(plan.payload.products[0]?.price).toBe(expected);
      }
    };
    await prisma.storePrice.create({ data: { ...keys, priceKgs: 101.17 } });
    await prisma.storePriceTypes.create({
      data: { ...keys, retailPriceKgs: 134.99, wholesalePriceKgs: 79 },
    });
    await verify(101.17);
    await prisma.organization.update({
      where: { id: org.id },
      data: { retailWholesaleEnabled: true },
    });
    await verify(134.99);
    await prisma.storePriceTypes.updateMany({ where: keys, data: { retailPriceKgs: null } });
    await verify(101.17);
    await prisma.storePrice.deleteMany({ where: keys });
    await prisma.product.update({ where: { id: product.id }, data: { basePriceKgs: null } });
    await verify(null);
  });

  it("preserves unmapped stores, rejects duplicate branches and never returns token material", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const other = await prisma.store.create({
      data: { organizationId: org.id, name: "Second", code: "B" },
    });
    const common = { organizationId: org.id, actorId: adminUser.id, requestId: "mapping" };
    const settings = await getMMarketSettings(org.id);
    expect(settings.integration.configured).toBe(true);
    expect((await getMMarketSettings(org.id, [store.id])).canConfigure).toBe(false);
    const saved = await updateMMarketConnection({ ...common, environment: MMarketEnvironment.DEV });
    expect(saved).not.toHaveProperty("apiTokenEncrypted");
    await expect(
      updateMMarketConnection({ ...common, environment: MMarketEnvironment.PROD }),
    ).rejects.toThrow("mMarketEnvironmentTokenRequired");
    await expect(
      updateMMarketBranchMappings({
        ...common,
        mappings: [{ storeId: other.id, mmarketBranchId: " branch-main " }],
      }),
    ).rejects.toThrow("mMarketDuplicateBranchMapping");
    await updateMMarketBranchMappings({
      ...common,
      mappings: [{ storeId: other.id, mmarketBranchId: "branch-second" }],
    });
    expect((await getMMarketSettings(org.id)).stores).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ storeId: store.id, mmarketBranchId: "branch-main" }),
        expect.objectContaining({ storeId: other.id, mmarketBranchId: "branch-second" }),
      ]),
    );
  });

  it("keeps preview offline and blocks unknown seller pairs even for ready-only exports", async () => {
    const { org, store, adminUser, product } = await prepareReadyMMarketData();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MMARKET_SPECS_KEYS_ENDPOINT_DEV", "https://dev.m-market.kg/specs");
    try {
      const view = await runMMarketPreflight(org.id, store.id);
      expect(view).toMatchObject({
        canExport: false,
        canExportReady: false,
        coverage: { status: "required", allowEmpty: true },
      });
      const snapshot = {
        ...firstSnapshot(),
        rows: [{ sku: product.sku, branch_id: "branch-outside", price: 1200, quantity: 4 }],
      };
      const check = await runMMarketPreflight(org.id, store.id, snapshot);
      expect(check.coverage).toMatchObject({
        status: "omitted",
        omitted: [{ sku: product.sku, branch_id: "branch-outside" }],
      });
      await expect(
        queueCatalog({
          organizationId: org.id,
          storeId: store.id,
          actorId: adminUser.id,
          requestId: "omitted",
          mode: "READY_ONLY",
          snapshot,
          fingerprint: check.fingerprint,
        }),
      ).rejects.toThrow("mMarketPreflightFailed");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await prisma.mMarketExportJob.count({ where: { orgId: org.id } })).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("treats a 200 without an explicit acknowledgement as uncertain and never replays it", async () => {
    const { org, adminUser, product } = await prepareReadyMMarketData();
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const request = { organizationId: org.id, actorId: adminUser.id, requestId: "uncertain" };
    const { job } = await requestMMarketExport(request);
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow("mMarketExportFailed");
    expect(await runMMarketExportJob({ jobId: job.id })).toMatchObject({ status: "skipped" });
    await expect(requestMMarketExport(request)).rejects.toThrow("mMarketPreflightFailed");
    const receipt = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(receipt.status).toBe("FAILED");
    expect(receipt.payloadStatsJson).toMatchObject({ providerAttempted: true });
    expect(
      await prisma.mMarketIncludedProduct.count({
        where: { orgId: org.id, lastExportedAt: { not: null } },
      }),
    ).toBe(0);
    expect((await runMMarketPreflight(org.id)).coverage.status).toBe("uncertain");
    await waitFor(() => Date.now() > receipt.finishedAt!.getTime());
    const checked = await runMMarketPreflight(org.id, undefined, {
      ...firstSnapshot(),
      rows: [{ sku: product.sku, branch_id: "branch-main", price: 1200, quantity: 5 }],
    });
    expect(checked.coverage).toMatchObject({ status: "matched", unchanged: 1, allowEmpty: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("polls compact summaries only and checks all branch permissions for details", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const other = await prisma.store.create({
      data: { organizationId: org.id, name: "Second", code: "B" },
    });
    const reason = "mMarketPhotoFailed";
    const photoIssue = { sku: "ABC", photo: 2 };
    const warnings = { total: 1, global: ["SPECS_VALIDATION_SKIPPED"] };
    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: "DEV",
        status: "FAILED",
        requestedById: adminUser.id,
        requestIdempotencyKey: "polling",
        errorReportJson: { reason, photoIssue, warnings, payload: { products: ["private"] } },
        responseJson: { body: "private" },
        payloadStatsJson: {
          sellerProof: { digest: "private" },
          fingerprint: "private",
          catalogStoreIds: [store.id, other.id],
          warningCount: 1,
          providerAttempted: true,
          productCount: 1,
        },
      },
    });
    const both = [store.id, other.id];
    expect(await listMMarketExportJobs(org.id, 50, [store.id])).toEqual([]);
    expect(await getMMarketExportJob(org.id, job.id, [store.id])).toBeNull();
    expect(await listMMarketExportJobs(org.id, 50, [])).toEqual([]);
    const [summary] = await listMMarketExportJobs(org.id, 50, both);
    expect(summary).toMatchObject({
      id: job.id,
      errorReportJson: { reason, photoIssue, warnings },
      payloadStatsJson: { productCount: 1, warningCount: 1, providerAttempted: true },
    });
    expect(JSON.stringify(summary)).not.toContain("private");
    expect(summary).not.toHaveProperty("leaseToken");
    expect((await getMMarketExportJob(org.id, job.id, both))?.errorReportJson).toEqual(
      job.errorReportJson,
    );
    expect(await listMMarketExportJobs("other-organization")).toEqual([]);
  });

  it("reads stored receipts only for the owning organization with access to all exported stores", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const other = await prisma.store.create({
      data: { organizationId: org.id, name: "Second", code: "B" },
    });
    const both = [store.id, other.id];
    const body = {
      success: true,
      import_log_id: 74,
      import_status_url: "/api/crm/products/import-logs/74/",
      characteristics: {
        summary: [
          { code: "NO_CATEGORY_V2", products: 2, merchant_category: "Биты", hint: "private" },
        ],
        warnings_count: 2,
        products_with_warnings: 2,
      },
    };
    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: "DEV",
        status: "COMPLETED_WITH_ERRORS",
        requestedById: adminUser.id,
        requestIdempotencyKey: "stored-receipt",
        payloadStatsJson: { catalogStoreIds: both, warningCount: 1 },
        responseJson: { httpStatus: 200, body, productResults: [{ sku: "private" }] },
      },
    });
    const [summary] = await listMMarketExportJobs(org.id, 50, both);
    expect(summary.providerWarningCount).toBeNull();
    expect(summary).not.toHaveProperty("responseJson");
    expect(await getMMarketImportReceipt(org.id, job.id, [])).toBeNull();
    expect(await getMMarketImportReceipt(org.id, job.id, [store.id])).toBeNull();
    expect(await getMMarketImportReceipt("other-org", job.id, both)).toBeNull();
    const result = await getMMarketImportReceipt(org.id, job.id, both);
    expect(result).toMatchObject({
      environment: "DEV",
      importLogId: 74,
      warningCount: 2,
      productsWithWarnings: 2,
      warnings: [{ merchantCategory: "Биты", products: 2 }],
    });
    expect(JSON.stringify(result)).not.toContain("private");
    await prisma.mMarketExportJob.update({ where: { id: job.id }, data: { status: "FAILED" } });
    expect(await getMMarketImportReceipt(org.id, job.id, both)).toBeNull();
  });

  it("reconstructs legacy SKUs only from the same receipt timestamp and exact exported set", async () => {
    const { org, store, adminUser, product } = await prepareReadyMMarketData();
    const finishedAt = new Date("2026-12-10T13:05:07.718Z");
    const body = {
      success: true,
      import_log_id: 91,
      import_status_url: "/api/crm/products/import-logs/91/",
    };
    const productResults = [
      { productId: product.id, status: "exported", sku: null },
      { productId: "not-sent", status: "skipped", sku: "ignore" },
    ];
    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: "DEV",
        status: "DONE",
        finishedAt,
        requestedById: adminUser.id,
        requestIdempotencyKey: "legacy-receipt",
        payloadStatsJson: { catalogStoreIds: [store.id], productCount: 1 },
        responseJson: { httpStatus: 200, body, productResults },
      },
    });
    const read = async () =>
      (await getMMarketImportReceipt(org.id, job.id, [store.id]))?.exportedSkus;
    expect(await read()).toBeNull();
    const where = { orgId: org.id, productId: product.id, storeId: store.id };
    await prisma.mMarketIncludedProduct.updateMany({
      where,
      data: { lastExportedAt: finishedAt, sentSku: "00097", sentBranchId: "branch-main" },
    });
    expect(await read()).toEqual(["00097"]);
    await prisma.mMarketIncludedProduct.updateMany({
      where,
      data: { lastExportedAt: new Date(finishedAt.getTime() + 1) },
    });
    expect(await read()).toBeNull();
    await prisma.mMarketIncludedProduct.updateMany({
      where,
      data: { lastExportedAt: finishedAt, sentBranchId: null },
    });
    expect(await read()).toBeNull();
    await prisma.mMarketExportJob.update({
      where: { id: job.id },
      data: { payloadStatsJson: { catalogStoreIds: [store.id], productCount: 2 } },
    });
    expect(await read()).toBeNull();
  });

  it("prevents second export request within the 15-minute cooldown window", async () => {
    const { org, adminUser } = await prepareReadyMMarketData();

    const first = await requestMMarketExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "export-1",
    });

    const second = await requestMMarketExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "export-2",
    });

    expect(first.job.status).toBe(MMarketExportJobStatus.QUEUED);
    expect(second.job.status).toBe(MMarketExportJobStatus.RATE_LIMITED);
    expect(second.remainingSeconds).toBeGreaterThan(0);
  });

  it("times out a stale running job and requires reconciliation before retrying", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const staleJob = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: MMarketEnvironment.DEV,
        status: MMarketExportJobStatus.RUNNING,
        requestedById: adminUser.id,
        startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        requestIdempotencyKey: "stale-mmarket-job",
        payloadStatsJson: { productCount: 1 },
      },
    });

    await expect(
      requestMMarketExport({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "export-after-stale",
      }),
    ).rejects.toThrow("mMarketPreflightFailed");
    expect(await prisma.mMarketExportJob.count({ where: { orgId: org.id } })).toBe(1);
    expect((await runMMarketPreflight(org.id, undefined, firstSnapshot())).coverage).toMatchObject({
      status: "uncertain",
      allowEmpty: false,
    });
    const refreshedStaleJob = await prisma.mMarketExportJob.findUniqueOrThrow({
      where: { id: staleJob.id },
    });

    expect(refreshedStaleJob.status).toBe(MMarketExportJobStatus.TIMED_OUT);
    expect(JSON.stringify(refreshedStaleJob.errorReportJson)).toContain("mMarketExportJobTimedOut");
  });

  it("recovers a stale queued export without calling the marketplace provider", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const staleJob = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: MMarketEnvironment.DEV,
        status: MMarketExportJobStatus.QUEUED,
        requestedById: adminUser.id,
        requestIdempotencyKey: "stale-queued-mmarket-job",
        payloadStatsJson: { productCount: 1 },
        createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runMMarketExportJob({ jobId: staleJob.id });
    const refreshed = await prisma.mMarketExportJob.findUniqueOrThrow({
      where: { id: staleJob.id },
    });

    expect(result).toMatchObject({ status: "skipped", details: { reason: "empty" } });
    expect(refreshed.status).toBe(MMarketExportJobStatus.TIMED_OUT);
    expect(JSON.stringify(refreshed.errorReportJson)).toContain("mMarketExportJobTimedOut");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([1, 3])(
    "previews and sends %i photos without changing the product or stock",
    async (count) => {
      const { org, product, store, adminUser } = await prepareReadyMMarketData();
      if (count === 1) {
        await prisma.productImage.deleteMany({ where: { productId: product.id } });
      }
      const input = { organizationId: org.id, productId: product.id, storeId: store.id };
      const readState = () =>
        prisma.product.findUniqueOrThrow({
          where: { id: product.id },
          include: {
            images: { orderBy: { position: "asc" } },
            variants: { orderBy: { id: "asc" } },
            mMarketDraft: true,
            storeProducts: { orderBy: { storeId: "asc" } },
            storePrices: true,
            inventorySnapshots: true,
          },
        });
      const before = await readState();
      await expect(previewMMarketPhotos({ ...input, storeId: "other" })).rejects.toMatchObject({
        message: "productNotFound",
      });
      const review = await previewMMarketPhotos(input);
      expect(await readState()).toEqual(before);
      expect(review.category).toBe("Фонари");
      expect(review.images).toHaveLength(count);
      const original = (await __buildMMarketExportPlanForTests(org.id)).payload.products[0];
      const post = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      vi.stubGlobal("fetch", post);
      const { job } = await requestMMarketExport({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "square-photos",
      });
      await runMMarketExportJob({ jobId: job.id });
      expect(post).toHaveBeenCalledTimes(1);
      expect(JSON.parse(post.mock.calls[0][1].body).products).toEqual([
        { ...original, images: review.images },
      ]);
      expect(await readState()).toEqual(before);
    },
  );

  it("never sends a partial snapshot on a photo failure and reports the SKU", async () => {
    const { org, product, adminUser } = await prepareReadyMMarketData();
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    const { job } = await requestMMarketExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "photo-error",
    });
    vi.mocked(readCatalogPhotoBytes).mockRejectedValueOnce(new Error("broken image"));
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow("mMarketPhotoFailed");
    expect(post).not.toHaveBeenCalled();
    const failed = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed.errorReportJson).toMatchObject({
      reason: "mMarketPhotoFailed",
      photoIssue: { sku: product.sku, photo: 1 },
    });
  });

  it("claims a queued export once under concurrent worker dispatch", async () => {
    const { org, adminUser, product } = await prepareReadyMMarketData();
    const previousSpecsEndpoint = process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    const acknowledgement = {
      success: true,
      import_log_id: 12345,
      import_status_url: "/api/crm/products/import-logs/12345/",
      characteristics: {
        summary: [{ code: "VALUE_NOT_FOUND", products: 1, value: "Чёрный" }],
        warnings_count: 1,
        products_with_warnings: 1,
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(acknowledgement), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const before = await Promise.all([
        prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
        prisma.inventorySnapshot.findMany({ where: { productId: product.id } }),
        prisma.storePrice.findMany({ where: { productId: product.id } }),
      ]);
      const requested = await requestMMarketExport({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "concurrent-export",
      });
      const results = await Promise.all([
        runMMarketExportJob({ jobId: requested.job.id }),
        runMMarketExportJob({ jobId: requested.job.id }),
      ]);
      const refreshed = await prisma.mMarketExportJob.findUniqueOrThrow({
        where: { id: requested.job.id },
      });

      expect(results.filter((result) => result.status === "ok")).toHaveLength(1);
      expect(results.filter((result) => result.status === "skipped")).toHaveLength(1);
      expect(refreshed.status).toBe(MMarketExportJobStatus.DONE);
      expect(refreshed.responseJson).toMatchObject({ httpStatus: 200, body: acknowledgement });
      const [summary] = await listMMarketExportJobs(org.id);
      expect(summary.providerWarningCount).toBe(1);
      expect(summary).not.toHaveProperty("responseJson");
      expect(await getMMarketImportReceipt(org.id, refreshed.id)).toMatchObject({
        importLogId: 12345,
        exportedSkus: [product.sku],
        warnings: [{ value: "Чёрный", products: 1 }],
      });
      expect(refreshed.errorReportJson).toBeNull();
      expect(
        await prisma.mMarketIntegration.findUniqueOrThrow({ where: { orgId: org.id } }),
      ).toMatchObject({ lastSyncStatus: MMarketLastSyncStatus.SUCCESS });
      expect(
        await prisma.mMarketIncludedProduct.count({
          where: {
            orgId: org.id,
            productId: product.id,
            sentSku: product.sku,
            lastExportedAt: { not: null },
          },
        }),
      ).toBe(1);
      expect(
        await Promise.all([
          prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
          prisma.inventorySnapshot.findMany({ where: { productId: product.id } }),
          prisma.storePrice.findMany({ where: { productId: product.id } }),
        ]),
      ).toEqual(before);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (previousSpecsEndpoint === undefined) {
        delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
      } else {
        process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV = previousSpecsEndpoint;
      }
    }
  });

  it.each([
    ["success", new Response(JSON.stringify({ ok: true }), { status: 200 })],
    ["failure", new Response("provider failed", { status: 503 })],
  ])(
    "fences a stale M-Market worker after timeout on held provider %s",
    async (_outcome, providerResponse) => {
      const { org, product, adminUser } = await prepareReadyMMarketData();
      const previousSpecsEndpoint = process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
      delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
      const heldProvider = deferred<Response>();
      const fetchMock = vi.fn().mockImplementation(() => heldProvider.promise);
      vi.stubGlobal("fetch", fetchMock);

      try {
        const requested = await requestMMarketExport({
          organizationId: org.id,
          actorId: adminUser.id,
          requestId: `m-market-fence-${_outcome}`,
        });
        const baselineTerminalAudits = await prisma.auditLog.count({
          where: {
            entity: "MMarketExportJob",
            entityId: requested.job.id,
            action: { in: ["MMARKET_EXPORT_FINISHED", "MMARKET_EXPORT_FAILED"] },
          },
        });
        const oldWorker = runMMarketExportJob({ jobId: requested.job.id });
        await waitFor(() => fetchMock.mock.calls.length === 1);
        await prisma.mMarketExportJob.update({
          where: { id: requested.job.id },
          data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
        });

        const recovery = await runMMarketExportJob({ jobId: requested.job.id });
        heldProvider.resolve(providerResponse);
        const staleResult = await oldWorker;
        const [job, includedProduct, integration, terminalAudits] = await Promise.all([
          prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: requested.job.id } }),
          prisma.mMarketIncludedProduct.findFirstOrThrow({
            where: { orgId: org.id, productId: product.id },
          }),
          prisma.mMarketIntegration.findUniqueOrThrow({ where: { orgId: org.id } }),
          prisma.auditLog.count({
            where: {
              entity: "MMarketExportJob",
              entityId: requested.job.id,
              action: { in: ["MMARKET_EXPORT_FINISHED", "MMARKET_EXPORT_FAILED"] },
            },
          }),
        ]);

        expect(recovery.status).toBe("skipped");
        expect(staleResult).toMatchObject({ status: "skipped", details: { reason: "leaseLost" } });
        expect(job.status).toBe(MMarketExportJobStatus.TIMED_OUT);
        expect(job.leaseToken).toBeNull();
        expect(includedProduct.lastExportedAt).toBeNull();
        expect(integration.lastErrorSummary).toBe("mMarketExportJobTimedOut");
        expect(terminalAudits).toBe(baselineTerminalAudits);
      } finally {
        if (previousSpecsEndpoint === undefined) {
          delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
        } else {
          process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV = previousSpecsEndpoint;
        }
      }
    },
  );

  it("queues export for ready products even when other included products fail preflight", async () => {
    const { org, adminUser, product, store, supplier, baseUnit } = await prepareReadyMMarketData();
    const previousSpecsEndpoint = process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const brokenProduct = await prisma.product.create({
        data: {
          organizationId: org.id,
          supplierId: supplier.id,
          sku: "BROKEN-READY-ONLY",
          name: "Broken Product",
          unit: baseUnit.code,
          baseUnitId: baseUnit.id,
          photoUrl: "https://cdn.example.com/images/broken-ready-only.jpg",
        },
      });
      await prisma.storeProduct.create({
        data: {
          organizationId: org.id,
          storeId: store.id,
          productId: brokenProduct.id,
          isActive: true,
        },
      });

      await prisma.inventorySnapshot.create({
        data: {
          storeId: store.id,
          productId: brokenProduct.id,
          variantKey: "BASE",
          onHand: 3,
          onOrder: 0,
          allowNegativeStock: store.allowNegativeStock,
        },
      });

      await updateMMarketProductSelection({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "ready-only-selection",
        productIds: [brokenProduct.id],
        included: true,
      });

      const preflight = await runMMarketPreflight(org.id);
      expect(preflight.canExport).toBe(false);
      expect(preflight.summary.productsReady).toBe(1);
      expect(preflight.summary.productsFailed).toBe(1);

      const previouslySent = { orgId: org.id, productId: brokenProduct.id, storeId: store.id };
      await prisma.mMarketIncludedProduct.updateMany({
        where: previouslySent,
        data: { lastExportedAt: new Date() },
      });
      await expect(
        requestMMarketExport({
          organizationId: org.id,
          actorId: adminUser.id,
          requestId: "preserve-exported",
          mode: "READY_ONLY",
        }),
      ).rejects.toThrow("mMarketPreflightFailed");
      expect(fetchMock).not.toHaveBeenCalled();
      await prisma.mMarketIncludedProduct.updateMany({
        where: previouslySent,
        data: { lastExportedAt: null },
      });
      const requested = await requestMMarketExport({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "ready-only-export",
        mode: "READY_ONLY",
      });

      const result = await runJob("mmarket-export", { jobId: requested.job.id });
      const [finishedJob, integration] = await Promise.all([
        prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: requested.job.id } }),
        prisma.mMarketIntegration.findUniqueOrThrow({ where: { orgId: org.id } }),
      ]);
      const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")) as {
        products?: Array<{ sku: string }>;
      };

      expect(requested.job.status).toBe(MMarketExportJobStatus.QUEUED);
      expect(result.status).toBe("ok");
      expect(finishedJob.status).toBe(MMarketExportJobStatus.COMPLETED_WITH_ERRORS);
      expect(finishedJob.errorReportJson).not.toBeNull();
      expect(integration.lastSyncStatus).toBe(MMarketLastSyncStatus.COMPLETED_WITH_ERRORS);
      expect(payload.products).toMatchObject([{ sku: product.sku, price: 1200 }]);
      expect(payload.products?.some((row) => row.sku === brokenProduct.sku)).toBe(false);
    } finally {
      if (previousSpecsEndpoint === undefined) {
        delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
      } else {
        process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV = previousSpecsEndpoint;
      }
    }
  });

  it("marks successfully exported products as exported in the products table", async () => {
    const { org, store, adminUser, product } = await prepareReadyMMarketData();
    const previousSpecsEndpoint = process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const requested = await requestMMarketExport({
        organizationId: org.id,
        actorId: adminUser.id,
        requestId: "export-success",
      });

      const result = await runJob("mmarket-export", { jobId: requested.job.id });
      const list = await listMMarketProducts({
        organizationId: org.id,
        page: 1,
        pageSize: 25,
      });
      const inclusion = await prisma.mMarketIncludedProduct.findUnique({
        where: {
          orgId_storeId_productId: {
            orgId: org.id,
            storeId: store.id,
            productId: product.id,
          },
        },
        select: {
          lastExportedAt: true,
        },
      });

      expect(result.status).toBe("ok");
      expect(fetchMock).toHaveBeenCalled();
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}"));
      expect(body.products).toMatchObject([{ sku: product.sku, price: 1200 }]);
      expect(inclusion?.lastExportedAt).toBeInstanceOf(Date);
      expect(list.items.find((row) => row.id === product.id)?.exportStatus).toBe("EXPORTED");
    } finally {
      if (previousSpecsEndpoint === undefined) {
        delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
      } else {
        process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV = previousSpecsEndpoint;
      }
    }
  });

  it("reconciles a mocked receipt, corrects the listing and revalidates a second full import", async () => {
    const { org, store, product, adminUser, scope, content } = await prepareReadyMMarketData();
    const sources = () =>
      Promise.all([
        prisma.product.findMany(),
        prisma.inventorySnapshot.findMany(),
        prisma.storePrice.findMany(),
        prisma.storePriceTypes.findMany(),
        prisma.productImage.findMany(),
      ]);
    const before = await sources();
    let id = 180;
    const provider = vi.fn(async (_url: unknown, _opts: RequestInit) => {
      id++;
      return new Response(
        JSON.stringify({
          success: true,
          import_log_id: id,
          import_status_url: "/api/crm/products/import-logs/" + id + "/",
          characteristics:
            id === 181
              ? {
                  summary: [{ code: "VALUE_NOT_FOUND", products: 1 }],
                  warnings_count: 1,
                  products_with_warnings: 1,
                }
              : { summary: [], warnings_count: 0, products_with_warnings: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", provider);
    const action = { organizationId: org.id, storeId: store.id, actorId: adminUser.id };
    const first = await requestMMarketExport({ ...action, requestId: "test-initial" });
    await runMMarketExportJob({ jobId: first.job.id });
    // The receipt and ledger must describe the same instant in every DB timezone.
    const completed = await prisma.mMarketExportJob.findUniqueOrThrow({
      where: { id: first.job.id },
    });
    const ledger = await prisma.mMarketIncludedProduct.findFirstOrThrow({
      where: { orgId: org.id, productId: product.id },
    });
    expect(ledger.lastExportedAt).toEqual(completed.finishedAt);
    const wire = JSON.parse(String(provider.mock.calls[0][1].body)).products[0];
    expect(wire.category).toEqual(content.category);
    expect(wire).not.toHaveProperty("category_id");
    expect(wire).not.toHaveProperty("sentCategory");
    const identity = await readMMarketImportIdentity(
      org.id,
      first.job.id,
      [store.id],
      [product.sku],
    );
    const other = await readMMarketImportIdentity(org.id, first.job.id, [store.id], ["unrelated"]);
    expect(other?.sentCategories.size).toBe(0);
    expect(identity?.sentCategories.get(product.sku)).toBe(wire.category);
    const receipt = await getMMarketImportReceipt(org.id, first.job.id, [store.id]);
    expect(receipt).not.toHaveProperty("sentCategories");
    expect(receipt).toMatchObject({
      importLogId: 181,
      warningCount: 1,
      exportedSkus: [product.sku],
    });
    const rejected = compareMMarketModerationCsv(
      "sku,status,reason\n" + product.sku + ",rejected,Color",
      receipt!.exportedSkus!,
    );
    expect(rejected.counts.rejected).toBe(1);
    const draft = await readDraft(scope, product.id);
    await editDraft(scope, {
      productId: product.id,
      hash: draft.hash,
      revision: draft.revision,
      categoryId: 4273,
      content: { ...content, color: "Серый металлик" },
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await runMMarketPreflight(org.id, store.id)).canExport).toBe(false);
    // Redis runs on its own clock. Check the real lock and expire only this
    // freshly seeded organization's key when advancing the test clock.
    const redis = getRedisPublisher();
    const lock = `mmarket:export:${org.id}`;
    if (redis) {
      const ttl = await redis.pttl(lock);
      expect(ttl).toBeGreaterThan(14 * 60 * 1000);
      expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      if (redis) expect(await redis.pexpire(lock, 0)).toBe(1);
      const snapshot = {
        ...firstSnapshot(),
        rows: [{ sku: product.sku, branch_id: "branch-main", quantity: 5, price: 1200 }],
      };
      const second = await requestMMarketExport({
        ...action,
        requestId: "test-correction",
        snapshot,
      });
      expect(second.job.status).toBe("QUEUED");
      await runMMarketExportJob({ jobId: second.job.id });
      expect(provider).toHaveBeenCalledTimes(2);
      const payloads = provider.mock.calls.map(
        ([, options]) => JSON.parse(String(options.body)).products,
      );
      expect(payloads[1]).toMatchObject([
        { sku: product.sku, price: 1200, stock: [{ branch_id: "branch-main", quantity: 5 }] },
      ]);
      expect(JSON.stringify(payloads[1])).toContain("Серый металлик");
      expect(JSON.stringify(payloads[0])).not.toContain("Серый металлик");
      const revised = await getMMarketImportReceipt(org.id, second.job.id, [store.id]);
      expect(revised).toMatchObject({
        importLogId: 182,
        warningCount: 0,
        exportedSkus: [product.sku],
      });
      expect(
        compareMMarketModerationCsv(
          "sku,status\n" + product.sku + ",approved",
          revised!.exportedSkus!,
        ).counts.accepted,
      ).toBe(1);
      expect(
        (await getMMarketImportReceipt(org.id, first.job.id, [store.id]))?.exportedSkus,
      ).toEqual([product.sku]);
      expect(await sources()).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("packs one selected SKU across stores and locks previously sent branch identities", async () => {
    const { org, product, store, adminUser } = await prepareReadyMMarketData();
    const second = await prisma.store.create({
      data: { organizationId: org.id, name: "Other", code: "OTHER" },
    });
    await prisma.storeProduct.create({
      data: { storeId: second.id, productId: product.id, organizationId: org.id },
    });
    await prisma.mMarketBranchMapping.create({
      data: { orgId: org.id, storeId: second.id, mmarketBranchId: "branch-two" },
    });
    await prisma.inventorySnapshot.create({
      data: {
        storeId: second.id,
        productId: product.id,
        onHand: 8,
        onOrder: 0,
        allowNegativeStock: false,
      },
    });
    const action = {
      organizationId: org.id,
      storeId: store.id,
      actorId: adminUser.id,
      requestId: "all-mapped",
      snapshot: firstSnapshot(),
    };
    const before = await runMMarketPreflight(org.id, store.id, action.snapshot);
    await updateMMarketProductSelection({
      ...action,
      storeId: second.id,
      productIds: [product.id],
      included: true,
    });
    await expect(queueCatalog({ ...action, fingerprint: before.fingerprint })).rejects.toThrow(
      "mMarketPreflightFailed",
    );
    const check = await runMMarketPreflight(org.id, store.id, action.snapshot);
    expect(check.listings).toHaveLength(1);
    expect(check.listings[0].stock).toEqual([
      { quantity: 5, branch_id: "branch-main" },
      { quantity: 8, branch_id: "branch-two" },
    ]);
    const post = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", post);
    const { job } = await queueCatalog({ ...action, fingerprint: check.fingerprint });
    await runMMarketExportJob({ jobId: job.id });
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(post.mock.calls[0][1].body).products[0].stock).toEqual(
      check.listings[0].stock,
    );
    expect(
      await prisma.mMarketIncludedProduct.count({
        where: { orgId: org.id, sentSku: product.sku, lastExportedAt: { not: null } },
      }),
    ).toBe(2);
    await expect(
      updateMMarketProductSelection({ ...action, productIds: [product.id], included: false }),
    ).rejects.toThrow("mMarketPreflightFailed");
    await prisma.mMarketBranchMapping.updateMany({
      where: { orgId: org.id, storeId: second.id },
      data: { mmarketBranchId: "remapped" },
    });
    expect(await runMMarketPreflight(org.id, store.id)).toMatchObject({
      omitted: 1,
      canExport: false,
      canExportReady: false,
    });
  });
  it("builds stock payload with mapped branch_id values", async () => {
    const { org } = await prepareReadyMMarketData();

    const plan = await __buildMMarketExportPlanForTests(
      org.id,
      "ALL_INCLUDED",
      undefined,
      firstSnapshot(),
    );
    const firstProduct = plan.payload.products[0];
    const payloadBytes = Buffer.byteLength(JSON.stringify(plan.payload), "utf8");

    expect(plan.preflight.canExport).toBe(true);
    expect(plan.errorReport).toMatchObject({
      environment: "DEV",
      endpoint: "https://dev.m-market.kg/api/crm/products/import_products/",
      payloadBytes,
      networkError: null,
      payloadStats: {
        productCount: 1,
        selectedProducts: 1,
        payloadBytes,
      },
      payload: {
        products: [
          {
            sku: firstProduct?.sku,
          },
        ],
      },
      specValidationMode: plan.preflight.specValidationMode,
    });
    expect(firstProduct?.stock).toEqual([
      {
        branch_id: "branch-main",
        quantity: 5,
      },
    ]);
    expect(firstProduct?.specs).toEqual({
      Тип: "фонарь",
      Цвет: "серый",
      Производители: "Test Factory",
      Модель: "ABC",
    });
  });

  it("skips products that are manually excluded from export", async () => {
    const { org, product, adminUser } = await prepareReadyMMarketData();

    await updateMMarketProductSelection({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "exclude-product",
      productIds: [product.id],
      included: false,
    });

    const preflight = await runMMarketPreflight(org.id);
    const plan = await __buildMMarketExportPlanForTests(org.id);

    expect(preflight.canExport).toBe(false);
    expect(preflight.blockers.byCode.NO_PRODUCTS_SELECTED).toBe(1);
    expect(preflight.summary.productsConsidered).toBe(0);
    expect(preflight.summary.productsReady).toBe(0);
    expect(plan.payload.products).toHaveLength(0);
  });
});
