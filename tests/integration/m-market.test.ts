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

import { prisma } from "@/server/db/prisma";
import { runJob } from "@/server/jobs";
import {
  __buildMMarketExportPlanForTests,
  assignDefaultCategoryToMMarketProducts,
  previewMMarketPhotos,
  listMMarketProducts,
  requestMMarketExport,
  runMMarketCatalogPreflight,
  runMMarketExportJob,
  runMMarketPreflight,
  updateMMarketBranchMappings,
  updateMMarketConnection,
  updateMMarketProductSelection,
} from "@/server/services/mMarket";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

vi.mock("@/server/services/productImageStorage", async (importOriginal) => ({
  ...await importOriginal<typeof ProductImageStorage>(),
  readCatalogPhotoBytes: vi.fn(async (url: string) => {
    const [r, g, b] = createHash("sha256").update(url).digest();
    return sharp({ create: { width: 20, height: 10, channels: 3, background: { r, g, b } } })
      .png().toBuffer();
  }),
  uploadProductImageBuffer: vi.fn(async ({ buffer }: { buffer: Buffer }) => {
    const { width, height, format } = await sharp(buffer).metadata();
    expect({ width, height, format }).toEqual({ width: 1200, height: 1200, format: "jpeg" });
    return { url: "https://media.example.com/" + createHash("sha256").update(buffer).digest("hex") + ".jpg", managed: true };
  }),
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

const requestReviewedExport = async (input: {
  organizationId: string;
  actorId: string;
  requestId: string;
}) => {
  const review = await runMMarketCatalogPreflight(input.organizationId);
  return requestMMarketExport({ ...input, reviewKey: review.reviewKey });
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

  const attributes = [
    { key: "type", label: "Тип", value: "Смартфон" },
    { key: "manufacturer", label: "Производители", value: "Example" },
    { key: "model", label: "Модель", value: "Basic" },
    { key: "color", label: "Цвет", value: "Черный" },
    { key: "material", label: "Материал", value: "metal" },
  ];

  await prisma.attributeDefinition.createMany({
    data: attributes.map(({ key, label }) => ({
      organizationId: org.id,
      key,
      labelRu: label,
      labelKg: label,
      type: AttributeType.TEXT,
      required: true,
      isActive: true,
    })),
  });

  await prisma.categoryAttributeTemplate.createMany({
    data: attributes.map(({ key }, order) => ({
      organizationId: org.id,
      category: "Phones",
      attributeKey: key,
      order,
    })),
  });

  await prisma.variantAttributeValue.createMany({
    data: attributes.map(({ key, value }) => ({
      organizationId: org.id,
      productId: product.id,
      variantId: variant.id,
      key,
      value,
    })),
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

  return { org, store, product, adminUser, supplier, baseUnit, variant };
};

describeDb("m-market integration", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected provider request in test")));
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
    expect(list.items[0]?.exportPriceKgs).toBe(1420);
    expect(list.items.some((row) => row.id === hiddenFromList.id)).toBe(false);
  });

  it("assigns the fallback category only to exported products missing category", async () => {
    const { org, product, adminUser, supplier, baseUnit } = await prepareReadyMMarketData();

    await prisma.product.update({
      where: { id: product.id },
      data: { category: null },
    });

    const excludedProduct = await prisma.product.create({
      data: {
        organizationId: org.id,
        supplierId: supplier.id,
        sku: "NO-CATEGORY-EXCLUDED",
        name: "Excluded No Category Product",
        unit: baseUnit.code,
        baseUnitId: baseUnit.id,
        photoUrl: "https://cdn.example.com/images/no-category-excluded.jpg",
      },
    });

    const before = await runMMarketPreflight(org.id);
    expect(before.blockers.byCode.MISSING_CATEGORY).toBe(1);

    const result = await assignDefaultCategoryToMMarketProducts({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "assign-default-category",
    });

    const refreshedIncludedProduct = await prisma.product.findUnique({
      where: { id: product.id },
      select: { category: true },
    });
    const refreshedExcludedProduct = await prisma.product.findUnique({
      where: { id: excludedProduct.id },
      select: { category: true },
    });

    expect(result.targetedCount).toBe(1);
    expect(result.updatedCount).toBe(1);
    expect(refreshedIncludedProduct?.category).toBe("Без категории");
    expect(refreshedExcludedProduct?.category).toBeNull();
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
    const plan = await __buildMMarketExportPlanForTests(org.id);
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

  it("enforces the 50-character description threshold", async () => {
    const { org, product } = await prepareReadyMMarketData();

    await prisma.product.update({
      where: { id: product.id },
      data: {
        description: "а".repeat(49),
      },
    });

    const preflight = await runMMarketPreflight(org.id);
    const failure = preflight.failedProducts.find((row) => row.sku === product.sku);

    expect(preflight.canExport).toBe(false);
    expect(failure?.productId).toBe(product.id);
    expect(failure?.issues).toContain("SHORT_DESCRIPTION");

    await prisma.product.update({
      where: { id: product.id },
      data: { description: "а".repeat(50) },
    });
    expect((await runMMarketPreflight(org.id)).canExport).toBe(true);
  });

  it("requires the provider's four canonical specs even if a product has other attributes", async () => {
    const { org, product } = await prepareReadyMMarketData();
    await prisma.variantAttributeValue.deleteMany({ where: { productId: product.id, key: "color" } });
    await prisma.categoryAttributeTemplate.deleteMany({ where: { organizationId: org.id, attributeKey: "color" } });

    const plan = await __buildMMarketExportPlanForTests(org.id);
    expect(plan.preflight.canExport).toBe(false);
    expect(plan.preflight.failedProducts[0]?.issues).toContain("MISSING_SPECS");
    expect(plan.payload.products).toHaveLength(0);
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

    const plan = await __buildMMarketExportPlanForTests(org.id);
    const firstProduct = plan.payload.products[0];

    expect(firstProduct).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(firstProduct, "discount")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(firstProduct, "similar_products_sku")).toBe(false);
  });

  it("adds 10 percent and 100 KGS to the exported price", async () => {
    const { org } = await prepareReadyMMarketData();

    const plan = await __buildMMarketExportPlanForTests(org.id);
    const firstProduct = plan.payload.products[0];

    expect(firstProduct?.price).toBe(1420);
  });

  it("prevents second export request within the 15-minute cooldown window", async () => {
    const { org, adminUser } = await prepareReadyMMarketData();

    const first = await requestReviewedExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "export-1",
    });

    const second = await requestReviewedExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "export-2",
    });

    expect(first.job.status).toBe(MMarketExportJobStatus.QUEUED);
    expect(second.job.status).toBe(MMarketExportJobStatus.RATE_LIMITED);
    expect(second.remainingSeconds).toBeGreaterThan(0);
  });

  it("marks stale running export jobs timed out before accepting a new export request", async () => {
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

    const requested = await requestReviewedExport({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "export-after-stale",
    });
    const refreshedStaleJob = await prisma.mMarketExportJob.findUniqueOrThrow({
      where: { id: staleJob.id },
    });

    expect(refreshedStaleJob.status).toBe(MMarketExportJobStatus.TIMED_OUT);
    expect(JSON.stringify(refreshedStaleJob.errorReportJson)).toContain("mMarketExportJobTimedOut");
    expect(requested.job.status).toBe(MMarketExportJobStatus.QUEUED);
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

  it("does not dispatch an unreviewed export that was queued before the full-catalog workflow", async () => {
    const { org, store, adminUser } = await prepareReadyMMarketData();
    const legacyJob = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        storeId: store.id,
        environment: MMarketEnvironment.DEV,
        status: MMarketExportJobStatus.QUEUED,
        requestedById: adminUser.id,
        requestIdempotencyKey: "unreviewed-legacy-job",
        payloadStatsJson: { productCount: 1 },
      },
    });

    await expect(runMMarketExportJob({ jobId: legacyJob.id })).rejects.toMatchObject({
      message: "mMarketFullCatalogReviewRequired",
    });

    const refreshed = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: legacyJob.id } });
    expect(refreshed.status).toBe(MMarketExportJobStatus.FAILED);
    expect(refreshed.errorReportJson).toMatchObject({ outcomeUnknown: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires a fresh review if stock changes before queuing or dispatch", async () => {
    const { org, store, product, adminUser } = await prepareReadyMMarketData();
    const snapshot = { storeId: store.id, productId: product.id, variantKey: "BASE" };
    const review = await runMMarketCatalogPreflight(org.id);
    const request = { organizationId: org.id, actorId: adminUser.id, requestId: "changed-stock" };

    await prisma.inventorySnapshot.update({
      where: { storeId_productId_variantKey: snapshot },
      data: { onHand: 4 },
    });
    await expect(requestMMarketExport({ ...request, reviewKey: review.reviewKey })).rejects.toMatchObject({
      message: "mMarketExportPlanChanged",
    });
    expect(await prisma.mMarketExportJob.count({ where: { orgId: org.id } })).toBe(0);

    const queued = await requestReviewedExport(request);
    await prisma.inventorySnapshot.update({
      where: { storeId_productId_variantKey: snapshot },
      data: { onHand: 3 },
    });
    await expect(runMMarketExportJob({ jobId: queued.job.id })).rejects.toMatchObject({
      message: "mMarketExportPlanChanged",
    });
    const finished = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: queued.job.id } });
    expect(finished.status).toBe(MMarketExportJobStatus.FAILED);
    expect(finished.errorReportJson).toMatchObject({ outcomeUnknown: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([1, 3])("previews and sends %i photos without changing the product or stock", async (count) => {
    const { org, product, store, adminUser } = await prepareReadyMMarketData();
    if (count === 1) {
      await prisma.productImage.deleteMany({ where: { productId: product.id } });
    }
    const input = { organizationId: org.id, productId: product.id, storeId: store.id };
    const readState = () => prisma.product.findUniqueOrThrow({
      where: { id: product.id },
      include: { images: { orderBy: { position: "asc" } }, storePrices: true, inventorySnapshots: true },
    });
    const before = await readState();
    await expect(previewMMarketPhotos({ ...input, storeId: "other" })).rejects.toMatchObject({
      message: "productNotFound",
    });
    const review = await previewMMarketPhotos(input);
    expect(review.category).toBe("Phones");
    expect(review.images).toHaveLength(count);
    const original = (await __buildMMarketExportPlanForTests(org.id)).payload.products[0];
    const post = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", post);
    const { job } = await requestReviewedExport({
      organizationId: org.id, actorId: adminUser.id, requestId: "square-photos",
    });
    await runMMarketExportJob({ jobId: job.id });
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(post.mock.calls[0][1].body).products).toEqual([
      { ...original, images: review.images },
    ]);
    expect(await readState()).toEqual(before);
  });

  it("stops before dispatch if stock changes while images are being prepared", async () => {
    const { org, product, adminUser, store } = await prepareReadyMMarketData();
    const { job } = await requestReviewedExport({
      organizationId: org.id, actorId: adminUser.id, requestId: "changed-during-photos",
    });
    vi.mocked(readCatalogPhotoBytes).mockImplementationOnce(async () => {
      await prisma.inventorySnapshot.update({
        where: { storeId_productId_variantKey: { storeId: store.id, productId: product.id, variantKey: "BASE" } },
        data: { onHand: { increment: 1 } },
      });
      return sharp({ create: { width: 12, height: 8, channels: 3, background: "black" } }).png().toBuffer();
    });
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow("mMarketExportPlanChanged");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never sends a partial snapshot on a photo failure and reports the SKU", async () => {
    const { org, product, adminUser } = await prepareReadyMMarketData();
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    const { job } = await requestReviewedExport({
      organizationId: org.id, actorId: adminUser.id, requestId: "photo-error",
    });
    vi.mocked(readCatalogPhotoBytes).mockRejectedValueOnce(new Error("broken image"));
    await expect(runMMarketExportJob({ jobId: job.id })).rejects.toThrow("mMarketPhotoFailed");
    expect(post).not.toHaveBeenCalled();
    const failed = await prisma.mMarketExportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed.errorReportJson).toMatchObject({
      reason: "mMarketPhotoFailed", photoIssue: { sku: product.sku, photo: 1 },
    });
  });

  it("claims a queued export once under concurrent worker dispatch", async () => {
    const { org, adminUser } = await prepareReadyMMarketData();
    const previousSpecsEndpoint = process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    delete process.env.MMARKET_SPECS_KEYS_ENDPOINT_DEV;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const requested = await requestReviewedExport({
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
        const requested = await requestReviewedExport({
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
        expect(job.errorReportJson).toMatchObject({ outcomeUnknown: true });
        expect(integration.lastErrorSummary).toBe("mMarketExportOutcomeUnknown");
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

  it("rejects partial exports when any selected product with stock fails preflight", async () => {
    const { org, adminUser, store, supplier, baseUnit } = await prepareReadyMMarketData();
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
        onHand: 3,
      },
    });
    await updateMMarketProductSelection({
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "ready-only-selection",
      productIds: [brokenProduct.id],
      included: true,
    });

    const preflight = await runMMarketCatalogPreflight(org.id);
    const request = {
      organizationId: org.id,
      actorId: adminUser.id,
      requestId: "ready-only-export",
      reviewKey: preflight.reviewKey,
    };

    expect(preflight.canExport).toBe(false);
    expect(preflight.summary).toMatchObject({ productsReady: 1, productsFailed: 1 });
    await expect(requestMMarketExport({ ...request, mode: "READY_ONLY" })).rejects.toMatchObject({
      message: "mMarketFullCatalogReviewRequired",
    });
    await expect(requestMMarketExport(request)).rejects.toMatchObject({ message: "mMarketPreflightFailed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(await prisma.mMarketExportJob.count({ where: { orgId: org.id } })).toBe(0);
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
      const requested = await requestReviewedExport({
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
      const integration = await prisma.mMarketIntegration.findUniqueOrThrow({ where: { orgId: org.id } });

      expect(result.status).toBe("ok");
      expect(fetchMock).toHaveBeenCalled();
      expect(integration.lastSyncStatus).toBe(MMarketLastSyncStatus.SUCCESS);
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

  it("builds stock payload with mapped branch_id values", async () => {
    const { org } = await prepareReadyMMarketData();

    const plan = await __buildMMarketExportPlanForTests(org.id);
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
      Тип: "Смартфон",
      Производители: "Example",
      Модель: "Basic",
      Цвет: "Черный",
      Материал: "metal",
    });
  });

  it("sends one reviewed organization snapshot with branch stock and blocks conflicting branch prices", async () => {
    const { org, store, adminUser, product } = await prepareReadyMMarketData();
    const outlet = await prisma.store.create({
      data: { organizationId: org.id, name: "Outlet", code: "OUTLET" },
    });
    await prisma.storeProduct.create({
      data: { organizationId: org.id, storeId: outlet.id, productId: product.id, isActive: true },
    });
    await prisma.inventorySnapshot.create({ data: { storeId: outlet.id, productId: product.id, onHand: 8 } });
    const request = { organizationId: org.id, actorId: adminUser.id, requestId: "catalog-two-branches" };
    await updateMMarketProductSelection({ ...request, storeId: outlet.id, productIds: [product.id], included: true });

    const missingMapping = await runMMarketCatalogPreflight(org.id);
    expect(missingMapping.canExport).toBe(false);
    expect(missingMapping.blockers.missingStoreMappings).toEqual([{ storeId: outlet.id, storeName: outlet.name }]);
    await updateMMarketBranchMappings({
      ...request,
      mappings: [{ storeId: outlet.id, mmarketBranchId: "branch-outlet" }],
    });

    const conflictingPrice = await prisma.storePrice.create({
      data: { organizationId: org.id, storeId: outlet.id, productId: product.id, priceKgs: 950 },
    });
    const blocked = await runMMarketCatalogPreflight(org.id);
    expect(blocked.canExport).toBe(false);
    expect(blocked.failedProducts[0]?.issues).toContain("CONFLICTING_BRANCH_PRICES");
    await expect(requestMMarketExport({ ...request, reviewKey: blocked.reviewKey })).rejects.toMatchObject({
      message: "mMarketPreflightFailed",
    });
    expect(fetch).not.toHaveBeenCalled();

    await prisma.storePrice.delete({ where: { id: conflictingPrice.id } });
    const currentStore = await runMMarketPreflight(org.id, store.id);
    expect(currentStore.catalogStores.map(({ storeId }) => storeId)).toEqual([store.id]);
    expect(currentStore.canExport).toBe(true);
    const review = await runMMarketCatalogPreflight(org.id);
    expect(review.canExport).toBe(true);
    expect(review.catalogStores.map(({ storeId }) => storeId)).toEqual(expect.arrayContaining([store.id, outlet.id]));
    expect(review.catalogStores).toHaveLength(2);

    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const queued = await requestMMarketExport({ ...request, reviewKey: review.reviewKey });
    expect(queued.job.storeId).toBeNull();
    expect(await runMMarketExportJob({ jobId: queued.job.id })).toMatchObject({ status: "ok" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { products } = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      sku: product.sku,
      stock: expect.arrayContaining([
        { branch_id: "branch-main", quantity: 5 },
        { branch_id: "branch-outlet", quantity: 8 },
      ]),
    });
    expect(products[0].stock).toHaveLength(2);
    expect(await prisma.mMarketIncludedProduct.count({
      where: { orgId: org.id, productId: product.id, lastExportedAt: { not: null } },
    })).toBe(2);
  });

  it("uses the enabled retail price consistently in the product list and the reviewed snapshot", async () => {
    const { org, store, product } = await prepareReadyMMarketData();
    await prisma.organization.update({
      where: { id: org.id },
      data: { retailWholesaleEnabled: true },
    });
    await prisma.storePriceTypes.create({
      data: {
        organizationId: org.id, storeId: store.id, productId: product.id,
        retailPriceKgs: 1600, wholesalePriceKgs: 790,
      },
    });
    const listed = await listMMarketProducts({ organizationId: org.id, storeId: store.id });
    const plan = await __buildMMarketExportPlanForTests(org.id);
    expect(listed.items.find((row) => row.id === product.id)?.exportPriceKgs).toBe(1860);
    expect(plan.payload.products.find((row) => row.sku === product.sku)?.price).toBe(1860);
  });

  it("clears previously acknowledged stock with an explicit zero but blocks an empty first snapshot", async () => {
    const { org, store, product } = await prepareReadyMMarketData();
    await prisma.inventorySnapshot.update({
      where: { storeId_productId_variantKey: { storeId: store.id, productId: product.id, variantKey: "BASE" } },
      data: { onHand: 0 },
    });

    const first = await __buildMMarketExportPlanForTests(org.id);
    expect(first.preflight.canExport).toBe(false);
    expect(first.preflight.blockers.byCode.NO_EXPORTABLE_STOCK).toBe(1);
    expect(first.payload.products).toHaveLength(0);

    await prisma.mMarketIncludedProduct.update({
      where: { orgId_storeId_productId: { orgId: org.id, storeId: store.id, productId: product.id } },
      data: { lastExportedAt: new Date() },
    });
    const subsequent = await __buildMMarketExportPlanForTests(org.id);
    expect(subsequent.preflight.canExport).toBe(true);
    expect(subsequent.payload.products[0]).toMatchObject({
      sku: product.sku,
      stock: [{ branch_id: "branch-main", quantity: 0 }],
    });
  });

  it("blocks selected products with positive variant stock instead of summing variants into one listing", async () => {
    const { org, store, product, variant } = await prepareReadyMMarketData();
    await prisma.inventorySnapshot.create({
      data: { storeId: store.id, productId: product.id, variantId: variant.id, variantKey: variant.id, onHand: 2 },
    });

    const plan = await __buildMMarketExportPlanForTests(org.id);
    expect(plan.preflight.canExport).toBe(false);
    expect(plan.preflight.failedProducts[0]?.issues).toContain("UNSUPPORTED_VARIANT_STOCK");
    expect(plan.payload.products).toHaveLength(0);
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
