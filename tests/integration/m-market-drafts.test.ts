import { createHash, randomUUID } from "node:crypto";

import { Prisma, type User } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as AiProvider from "@/server/services/aiProvider";
import type * as ProductAiImages from "@/server/services/productAiImages";
import { MMARKET_PHOTO_ANALYSIS_VERSION } from "@/lib/mMarketDraft";
import { AI_PRIVACY_CONSENT_VERSION } from "@/lib/aiPrivacy";
import { prisma } from "@/server/db/prisma";
import { getLogger } from "@/server/logging";
import { mMarketRouter } from "@/server/trpc/routers/mMarket";
import { readCatalogSelectionIds, readCatalogSnapshot } from "@/server/services/mMarketCatalogPage";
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
    logger: getLogger("m-market-drafts-test"),
    impersonator: null,
    impersonationSessionId: null,
    ip: null,
  });

const provider = vi.hoisted(() => vi.fn());
vi.mock("@/server/services/aiProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof AiProvider>()),
  resolveTextAiConfig: () => ({ provider: "openai", model: "test" }),
  fetchAiResponse: provider,
}));
vi.mock("@/server/services/productAiImages", async (importOriginal) => ({
  ...(await importOriginal<typeof ProductAiImages>()),
  prepareProductLabelViews: async (url: string) =>
    url.includes("broken") ? [] : ["data:image/jpeg;base64,abc"],
}));
const responseFor = (value: unknown) =>
  Response.json({
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
  });
const evidence = { label: "", brand: "", makerSource: "", overlay: "none", rating: "" };
const suggestion = {
  category: "Инструменты",
  description: "Ручной инструмент с рукояткой для установки крепёжных элементов.",
  type: "Отвёртка",
  model: "A-16",
  color: "Синий",
  manufacturer: "Неподтверждённое название",
};
const setup = async () => {
  const seed = await seedBase({ plan: "ENTERPRISE" });
  const { org, store, product, adminUser } = seed;
  await prisma.user.update({
    where: { id: adminUser.id },
    data: {
      aiConsentVersion: AI_PRIVACY_CONSENT_VERSION,
      aiConsentGrantedAt: new Date(),
      aiConsentRevokedAt: null,
    },
  });
  await prisma.mMarketBranchMapping.create({
    data: { orgId: org.id, storeId: store.id, mmarketBranchId: "101" },
  });
  await prisma.product.update({
    where: { id: product.id },
    data: { name: "Отвёртка A-16", photoUrl: null, description: null, category: null },
  });
  await prisma.inventorySnapshot.create({
    data: {
      productId: product.id,
      storeId: store.id,
      onHand: 7,
      onOrder: 0,
      allowNegativeStock: false,
    },
  });
  return { ...seed, api: callerFor(adminUser).drafts, ids: { productIds: [product.id] } };
};
const snapshot = async () =>
  Promise.all([
    prisma.product.findMany(),
    prisma.variantAttributeValue.findMany(),
    prisma.inventorySnapshot.findMany(),
    prisma.storePrice.findMany(),
    prisma.mMarketIncludedProduct.findMany(),
    prisma.mMarketExportJob.findMany(),
  ]);

describeDb("MMarket private drafts", () => {
  beforeEach(async () => {
    await resetDatabase();
    provider.mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("No network in draft tests");
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  it("repairs an exact submitted revision only in the channel, without transmitting", async () => {
    const { api, product, ids, org, adminUser, store } = await setup();
    await prisma.product.update({
      where: { id: product.id },
      data: { photoUrl: "https://example.org/old.jpg" },
    });
    await api.create(ids);
    const body = {
      success: true,
      import_log_id: 7,
      import_status_url: "/api/crm/products/import-logs/7/",
    };
    const exported = { productId: product.id, sku: product.sku, status: "exported" };
    const job = await prisma.mMarketExportJob.create({
      data: {
        orgId: org.id,
        environment: "DEV",
        status: "DONE",
        requestIdempotencyKey: randomUUID(),
        requestedById: adminUser.id,
        payloadStatsJson: { catalogStoreIds: [store.id], productCount: 1 },
        responseJson: {
          body,
          productResults: [exported],
        },
      },
    });
    const legacy = await snapshot();
    const input = { jobId: job.id, skus: [product.sku] };
    await expect(api.reviewModeration({ ...input, skus: ["not-in-receipt"] })).rejects.toThrow();
    await expect(api.reviewModeration({ ...input, jobId: "foreign" })).rejects.toThrow();
    expect((await api.reviewModeration(input))[0].sentCategory).toBeNull();
    expect(await snapshot()).toEqual(legacy);
    await prisma.mMarketExportJob.update({
      where: { id: job.id },
      data: {
        responseJson: {
          body,
          productResults: [{ ...exported, sentCategory: "Насадки для электроинструмента" }],
        },
      },
    });
    const before = await snapshot();
    const [{ sku, revision, fingerprint, sentCategory, categoryName }] =
      await api.reviewModeration(input);
    expect(sentCategory).toBe("Насадки для электроинструмента");
    expect(categoryName).not.toBe(sentCategory);
    const request = {
      jobId: job.id,
      targets: [{ sku, revision, fingerprint }],
      confirmed: true as const,
      change: { kind: "photo" as const, url: "https://example.org/new.jpg" },
    };
    await expect(api.repairModeration(request)).resolves.toEqual({ saved: [sku] });
    await expect(api.repairModeration(request)).rejects.toThrow();
    const fresh = await api.get({ productId: product.id });
    expect(fresh.listing.photoUrls).toEqual([request.change.url]);
    expect(fresh.photoCheck).toBe(true);
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("holds a legacy water meter mapped to a detector without rewriting the listing or source", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Счётчик воды СВК-15", category: "Детекторы проводки, труб и конструкций" },
    });
    const before = await snapshot();
    await api.create(ids);
    const item = await api.get({ productId });
    expect(item).toMatchObject({ categoryConflict: true, categoryCheck: true });
    expect(item.content.category).toBe("Детекторы проводки, труб и конструкций");
    expect((await api.preview()).rows[0].reasons).toContain("categoryCheck");
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("fills the exact category path and explicit specifications only in an untouched draft", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Инструмент для разметки",
        category: "Строительство и ремонт > Измерительные инструменты > Линейки и угольники",
        description:
          "Производитель: ООО «Пример»\nТип товара: Инструмент\nЦвет: Чёрный\nМодель: DEMO-13",
      },
    });
    const before = await snapshot();
    await api.create(ids);
    await api.prepare({ targets: [{ productId, revision: 1 }] });
    const prepared = await api.get({ productId });
    expect(prepared.content).toMatchObject({
      category: "Линейки и угольники",
      manufacturer: "ООО «Пример»",
      type: "Инструмент",
      color: "Чёрный",
      model: "DEMO-13",
    });
    expect(prepared.review).toMatchObject({
      makerKind: "source-manufacturer",
      makerSource: "Производитель: ООО «Пример»",
    });
    expect(await api.prepare({ targets: [{ productId, revision: prepared.revision }] })).toEqual({
      created: 0,
      updated: 0,
      filled: 0,
    });
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("uses a declared brand in the isolated listing once, without reusing a title suffix as proof", async () => {
    const { api, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Насос циркуляционный ACME 25-8-180",
        description: "Бренд: ACME\nЦиркуляционный насос для замкнутого контура отопления.",
      },
    });
    const before = await snapshot();
    await api.prepare({ targets: [{ productId, revision: 0 }] });
    const item = await api.get({ productId });
    expect(item.content.manufacturer).toBe("ACME");
    expect(item.review).toMatchObject({
      makerKind: "source-brand",
      brand: "ACME",
      makerSource: "Бренд: ACME",
    });
    expect(await api.prepare({ targets: [{ productId, revision: item.revision }] })).toEqual({
      created: 0,
      updated: 0,
      filled: 0,
    });
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("recovers a proven legacy AI revision locally and keeps real photo conflicts and manual edits", async () => {
    const { api, product, org, ids, adminUser } = await setup();
    const productId = product.id;
    const name = "Канал. Тройник 110 серый ACME";
    await prisma.product.update({
      where: { id: productId },
      data: { name, photoUrl: "https://example.invalid/photo.jpg", basePriceKgs: 103 },
    });
    await api.create(ids);
    const aiAt = new Date(Date.now() - 1000);
    const review = {
      brand: "ACME",
      makerSource: "",
      categoryHint: "канализационный фитинг",
      filled: [],
      checks: [{ kind: "identity", title: name, photo: "тройник трубный" }],
    };
    await prisma.mMarketDraft.updateMany({
      where: { productId, organizationId: org.id },
      data: {
        revision: 2,
        aiAt,
        review,
        manufacturer: "ACME",
        model: "110",
        color: "Серый",
        description: "Канализационный тройник для соединения труб и устройства ответвления.",
      },
    });
    await prisma.mMarketDraftJob.create({
      data: {
        organizationId: org.id,
        createdById: adminUser.id,
        requestId: randomUUID(),
        targetDigest: "legacy-test",
        status: "COMPLETED",
        startedAt: new Date(aiAt.getTime() - 1000),
        completedAt: new Date(),
        items: {
          create: {
            productId,
            revision: 1,
            position: 0,
            status: "SUCCEEDED",
            completedAt: new Date(),
          },
        },
      },
    });
    const before = await snapshot();
    expect((await api.summaries(ids))[0]).toMatchObject({ canPrepare: true, photoCheck: true });
    expect(await api.prepare({ targets: [{ productId, revision: 2 }] })).toMatchObject({
      updated: 1,
    });
    const result = await api.get({ productId });
    expect(result).toMatchObject({
      categoryCheck: false,
      photoCheck: false,
      content: { category: "Сифоны, трапы, донные клапаны", manufacturer: "ACME" },
    });
    expect((await api.preview()).passed).toBe(1);
    expect(await api.prepare({ targets: [{ productId, revision: result.revision }] })).toEqual({
      created: 0,
      updated: 0,
      filled: 0,
    });
    await api.edit({
      productId,
      revision: result.revision,
      hash: result.hash,
      content: { ...result.content, description: "" },
    });
    expect(await api.prepare({ targets: [{ productId, revision: result.revision + 1 }] })).toEqual({
      created: 0,
      updated: 0,
      filled: 0,
    });
    expect((await api.get({ productId })).content.description).toBe("");
    expect(provider).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it("exposes a local option once and retains conflicting photo evidence without spending credits", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Фланец стальной PN16 DN50",
        category: null,
        photoUrl: "https://example.invalid/flange.jpg",
      },
    });
    await api.create(ids);
    const before = await snapshot();
    const check = { kind: "identity", title: "Фланец стальной PN16 DN50", photo: "шайба" };
    const photo = {
      ...evidence,
      type: "шайба",
      category: "шайба",
      description: "",
      color: "",
      manufacturer: "",
      model: "",
    };
    const aiAt = new Date();
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: {
        revision: 2,
        aiAt,
        type: "Фланец",
        category: "",
        categoryId: null,
        model: "",
        review: {
          aiRevision: 2,
          analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION,
          brand: "",
          makerSource: "",
          categoryHint: "",
          checks: [check],
          photoObservation: photo,
        },
      },
    });
    expect((await api.summaries(ids))[0]).toMatchObject({ canPrepare: true, photoCheck: true });
    expect(await api.prepare({ targets: [{ productId, revision: 2 }] })).toMatchObject({
      updated: 1,
      filled: 1,
    });
    const updated = await prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    expect(updated).toMatchObject({
      revision: 3,
      model: "Вариант PN16 DN50",
      aiAt,
      review: { checks: [check], photoObservation: photo },
    });
    expect((await api.summaries(ids))[0]).toMatchObject({ canPrepare: false, photoCheck: true });
    expect(await api.prepare({ targets: [{ productId, revision: 3 }] })).toMatchObject({
      updated: 0,
    });
    expect(provider).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it("does not infer a mixer accessory from a ball valve photo on replay", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Кран 15м/15п оригинал",
        category: null,
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    await api.create(ids);
    const before = await snapshot();
    const photo = {
      ...evidence,
      category: "шаровой кран",
      type: "шаровой кран с резьбой",
      description: "Металлический кран с рычажной рукояткой для перекрытия воды в трубопроводе.",
      color: "Серый",
      brand: "",
      manufacturer: "",
      model: "",
    };
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: {
        revision: 2,
        aiAt: new Date(),
        category: "",
        categoryId: null,
        type: "Кран",
        manufacturer: "",
        review: {
          aiRevision: 2,
          analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION - 1,
          brand: "",
          makerSource: "",
          categoryHint: "шаровой кран",
          checks: [],
          photoObservation: photo,
        },
      },
    });
    expect(await api.prepare({ targets: [{ productId, revision: 2 }] })).toMatchObject({
      updated: 1,
    });
    const item = await api.get({ productId });
    expect(item.categoryOption?.id).toBeUndefined();
    expect(item.content.type).toBe("Кран");
    expect(await api.prepare({ targets: [{ productId, revision: item.revision }] })).toMatchObject({
      updated: 0,
    });
    expect(provider).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it("replays only the authorized automatic revision after an explicit brand assignment", async () => {
    const { api, ids, product, adminUser } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Заглушка м желтый 15",
        category: null,
        photoUrl: "https://example.invalid/plug.png",
        basePriceKgs: 103,
      },
    });
    await api.create(ids);
    const before = await snapshot();
    const photo = {
      ...evidence,
      category: "Резьбовая заглушка",
      type: "заглушка",
      description: "Резьбовая сантехническая заглушка для закрытия отвода трубы.",
      color: "Жёлтый",
      manufacturer: "",
      model: "",
    };
    const proof = {
      kind: "selected-brand",
      by: adminUser.id,
      at: new Date().toISOString(),
      brand: "ACME",
      manufacturer: "Acme",
    };
    const prior = {
      aiRevision: 2,
      analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION - 1,
      brand: "",
      makerSource: "",
      categoryHint: photo.category,
      checks: [],
      photoObservation: photo,
      filled: ["category"],
    };
    const replace = async (extra: Prisma.MMarketDraftUpdateManyMutationInput) =>
      prisma.mMarketDraft.updateMany({
        where: { productId },
        data: {
          category: "Комплектующие для смесителей",
          categoryId: 3949,
          aiAt: new Date(),
          updatedById: adminUser.id,
          manufacturer: "Acme",
          type: "Заглушка",
          model: "",
          revision: 3,
          review: prior,
          makerConfirmation: proof,
          ...extra,
        },
      });
    const run = (revision: number) => api.prepare({ targets: [{ productId, revision }] });
    await replace({ revision: 4 });
    expect(await run(4)).toMatchObject({ updated: 0 });
    await replace({ makerConfirmation: { ...proof, by: "other" } });
    expect(await run(3)).toMatchObject({ updated: 0 });
    await replace({ review: { ...prior, checks: [{ kind: "rating", title: "15", photo: "25" }] } });
    await run(3);
    const disputed = await api.get({ productId });
    expect(disputed.photoCheck).toBe(true);
    expect(disputed.categoryOption?.id).toBe(3949);
    await replace({});
    expect(await run(3)).toMatchObject({ updated: 1 });
    const result = await api.get({ productId });
    expect(result.categoryOption?.id).toBe(3946);
    expect(result.content.manufacturer).toBe("Acme");
    expect(await run(result.revision)).toMatchObject({ updated: 0 });
    const saved = await prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    expect(saved.makerConfirmation).toEqual(proof);
    expect(saved.review).toMatchObject({ photoObservation: photo });
    await replace({
      review: { ...prior, photoObservation: { ...photo, brand: "Other", label: "Other" } },
    });
    await run(3);
    const mismatch = await api.get({ productId });
    expect(mismatch.content.manufacturer).toBe("Acme");
    expect(mismatch.photoCheck).toBe(true);
    const mismatchRow = await prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    expect(mismatchRow.review).toMatchObject({
      checks: [{ kind: "brand", title: "Acme", photo: "Other" }],
    });

    expect(provider).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it("uses the same observed category after recognition and on an unpaid local replay", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Индукционная плита 3500w S-211 ACME",
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    const before = await snapshot();
    await api.create(ids);
    provider.mockResolvedValueOnce(
      responseFor({
        ...evidence,
        category: "индукционная плитка",
        type: "индукционная плитка",
        description:
          "Настольная индукционная плитка с гладкой стеклянной поверхностью и сенсорным управлением.",
        color: "Чёрный",
        manufacturer: "",
        model: "S-211",
        label: "ACME S-211 3500 W",
        brand: "ACME",
        rating: "3500 W",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    const item = await api.get({ productId });
    expect(item.categoryOption?.id).toBe(4553);
    expect(item.photoCheck).toBe(false);
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: { category: "", categoryId: null },
    });
    expect(await api.prepare({ targets: [{ productId, revision: item.revision }] })).toMatchObject({
      updated: 1,
    });
    const result = await api.get({ productId });
    expect(result.categoryOption?.id).toBe(4553);
    expect(
      await api.prepare({ targets: [{ productId, revision: result.revision }] }),
    ).toMatchObject({ updated: 0 });
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });
  it("retains the source size but keeps a photographed diameter conflict out of the export", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Канал. Крестовина 50х50х50 90 градусов (сер) ACME",
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    const before = await snapshot();
    await api.create(ids);
    provider.mockResolvedValueOnce(
      responseFor({
        ...evidence,
        category: "Канализационная крестовина",
        type: "Крестовина",
        description: "Серая пластиковая крестовина для соединения канализационных труб.",
        color: "Серый",
        manufacturer: "",
        model: "",
        label: "DN 110x110x110x87°",
        brand: "",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    const result = await api.get({ productId });
    expect(result.photoCheck).toBe(true);
    expect(result.content.model).toBe("Размер 50х50х50 90 градусов");
    expect((await api.preview()).passed).toBe(0);
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });
  it("saves an independent AI observation and produces a ready draft without changing goods", async () => {
    const { api, ids, product, org } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Сифон А-5007 ОРИО",
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    await api.create(ids);
    const before = await snapshot();
    provider.mockResolvedValueOnce(
      responseFor({
        category: "Сифон",
        type: "Сифон",
        description: "Сифон для отвода воды и подключения сантехнического оборудования.",
        color: "Белый",
        manufacturer: "",
        model: "A-5007",
        label: "ORIO A-5007",
        brand: "ORIO",
        makerSource: "",
        overlay: "none",
        rating: "",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    const result = await api.get({ productId });
    expect(result).toMatchObject({
      categoryCheck: false,
      photoCheck: false,
      content: { category: "Сифоны, трапы, донные клапаны", color: "Белый", manufacturer: "ORIO" },
    });
    expect(result.review).not.toHaveProperty("photoObservation");
    const stored = await prisma.mMarketDraft.findUniqueOrThrow({
      where: { productId_organizationId: { productId, organizationId: org.id } },
    });
    expect(stored.review).toMatchObject({
      aiRevision: 2,
      analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION,
      photoObservation: { brand: "ORIO", label: "ORIO A-5007" },
    });
    expect((await api.preview()).passed).toBe(1);
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });
  it("screens an existing complete cover once, blocks preview and verifies its replacement separately", async () => {
    const { api, ids, product, org } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Сифон А-5007 ОРИО",
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    const before = await snapshot();
    await api.create(ids);
    const original = await api.get({ productId });
    const content = {
      category: "Сифоны, трапы, донные клапаны",
      type: "Сифон",
      manufacturer: "ORIO",
      color: "Белый",
      model: "A-5007",
      description: "Сифон для отвода воды и подключения сантехнического оборудования.",
    };
    await api.edit({ productId, hash: original.hash, revision: 1, content });
    const legacy = { ...content, label: "ORIO A-5007", brand: "ORIO", rating: "", makerSource: "" };
    await prisma.mMarketDraft.updateMany({
      where: { productId, organizationId: org.id },
      data: {
        aiAt: new Date(),
        review: {
          brand: "ORIO",
          categoryHint: "",
          makerSource: "",
          checks: [],
          photoObservation: legacy,
        },
      },
    });
    expect((await api.summaries(ids))[0].canInspectPhoto).toBe(true);
    expect((await api.preview()).passed).toBe(1);
    provider.mockResolvedValueOnce(
      responseFor({ ...legacy, overlay: "watermark", description: "Do not overwrite" }),
    );
    await api.fill({ productId, revision: 2, allowProvider: true });
    const item = await api.get({ productId });
    expect(item.content).toEqual(content);
    expect(item.review?.checks).toEqual([{ kind: "watermark", title: "", photo: "" }]);
    const stored = await prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    expect(stored.review).toMatchObject({ photoObservation: legacy, coverInspection: "watermark" });
    expect((await api.preview()).rows[0].reasons).toContain("photoCheck");
    await expect(api.fill({ productId, revision: 3, allowProvider: true })).rejects.toThrow();
    const replace = {
      productId,
      revision: 3,
      hash: item.hash,
      content,
      listing: { listingTitle: "", photoUrls: ["https://example.invalid/replacement.jpg"] },
    };
    await expect(api.edit({ ...replace, photoVerified: true })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await api.edit(replace);
    const changed = await api.get({ productId });
    expect(changed.photoCheck).toBe(true);
    expect(changed.review?.checks.map((check) => check.kind)).toEqual(["identity"]);
    await api.edit({ ...replace, revision: 4, photoVerified: true });
    expect((await api.preview()).passed).toBe(1);
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });

  it("offers one paid label check on a filled draft, preserving brand proof and the previous observation", async () => {
    const { api, ids, org, product, adminUser } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Бур по бетону 6*300 ACME",
        photoUrl: "https://example.invalid/marked.jpg",
        basePriceKgs: 105,
      },
    });
    await api.create(ids);
    const proof = {
      kind: "selected-brand",
      brand: "ACME",
      manufacturer: "Acme",
      by: adminUser.id,
      at: new Date().toISOString(),
    };
    const photo = {
      type: "Бур по бетону",
      category: "Буры",
      label: "ACME",
      color: "Серый",
      description: "Бур по бетону с рабочим наконечником и спиральной канавкой.",
      manufacturer: "",
      model: "",
      brand: "ACME",
      makerSource: "",
      rating: "",
      overlay: "none",
    };
    const old = {
      aiRevision: 2,
      analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION,
      brand: "ACME",
      makerSource: "",
      categoryHint: "Буры",
      checks: [{ kind: "unreadable", title: "6×300", photo: "" }],
      photoObservation: photo,
    };
    const where = { productId, organizationId: org.id };
    const replace = (revision: number, review: typeof old) =>
      prisma.mMarketDraft.updateMany({
        where,
        data: {
          revision,
          aiAt: new Date(),
          review,
          updatedById: adminUser.id,
          manufacturer: "Acme",
          makerConfirmation: proof,
          category: "Буры",
          type: photo.type,
          color: photo.color,
          model: "Размер 6×300",
          description: photo.description,
        },
      });
    await replace(4, old);
    expect((await api.summaries(ids))[0].photoReanalysis).toBeUndefined();
    await replace(3, { ...old, checks: [{ kind: "rating", title: "6×300", photo: "6×200" }] });
    expect((await api.summaries(ids))[0].photoReanalysis).toBeUndefined();
    await replace(3, old);
    expect((await api.summaries(ids))[0]).toMatchObject({
      photoReanalysis: true,
      photoIssue: "unreadable",
      missing: [],
    });
    const before = await snapshot();
    provider.mockResolvedValueOnce(responseFor({ ...photo, label: "ACME 6×300" }));
    await api.fill({ productId, revision: 3, allowProvider: true });
    expect((await api.summaries(ids))[0]).toMatchObject({ photoCheck: false, revision: 4 });
    expect((await api.get({ productId })).review).not.toHaveProperty("priorObservation");
    expect(await prisma.mMarketDraft.findFirstOrThrow({ where })).toMatchObject({
      makerConfirmation: proof,
      manufacturer: "Acme",
      review: { labelRecheck: true, priorObservation: photo },
    });
    await expect(api.fill({ productId, revision: 4, allowProvider: true })).rejects.toThrow();
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });

  it("allows one explicitly approved reanalysis of a legacy photo while retaining positive discrepancies", async () => {
    const { api, ids, org, product, adminUser } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Сифон А-5007 ОРИО",
        photoUrl: "https://example.invalid/photo.jpg",
        basePriceKgs: 103,
      },
    });
    await api.create(ids);
    const aiAt = new Date(Date.now() - 1000);
    const check = { kind: "brand", title: "ОРИО", photo: "OTHER" };
    await prisma.mMarketDraft.updateMany({
      where: { productId, organizationId: org.id },
      data: {
        revision: 2,
        aiAt,
        review: {
          brand: "ОРИО",
          makerSource: "",
          categoryHint: "Сифон",
          filled: [],
          checks: [check],
        },
      },
    });
    await prisma.mMarketDraftJob.create({
      data: {
        organizationId: org.id,
        createdById: adminUser.id,
        requestId: randomUUID(),
        targetDigest: "legacy-paid-test",
        status: "COMPLETED",
        startedAt: new Date(aiAt.getTime() - 1000),
        completedAt: new Date(),
        items: {
          create: {
            productId,
            revision: 1,
            position: 0,
            status: "SUCCEEDED",
            completedAt: new Date(),
          },
        },
      },
    });
    const before = await snapshot();
    expect((await api.summaries(ids))[0]).toMatchObject({ photoReanalysis: true });
    expect(provider).not.toHaveBeenCalled();
    provider.mockResolvedValueOnce(
      responseFor({
        category: "Сифон",
        type: "Сифон",
        description: "Сифон для отвода воды и подключения сантехнического оборудования.",
        color: "Белый",
        manufacturer: "",
        model: "A-5007",
        label: "ORIO A-5007",
        brand: "ORIO",
        makerSource: "",
        overlay: "none",
        rating: "",
      }),
    );
    await api.fill({ productId, revision: 2, allowProvider: true });
    const result = await api.get({ productId });
    expect(result.review?.checks).toContainEqual(check);
    expect(result.photoCheck).toBe(true);
    expect((await api.preview()).passed).toBe(0);
    expect((await api.summaries(ids))[0].photoReanalysis).toBeUndefined();
    await expect(api.fill({ productId, revision: 3, allowProvider: true })).rejects.toThrow();
    expect(provider).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(before);
  });
  it("prepares existing and new listings locally, without losing edits or silently attesting a maker", async () => {
    const { api, product, org, store, ids, adminUser } = await setup();
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Сифон бутылочный с круглым переливом А-5007 ОРИО",
        category: "Инженерная сантехника",
      },
    });
    const other = await prisma.product.create({
      data: {
        organizationId: org.id,
        name: "Сифон ванны А70089 ОРИО",
        sku: "REFERENCE-2",
        unit: product.unit,
        baseUnitId: product.baseUnitId,
        storeProducts: { create: { organizationId: org.id, storeId: store.id, isActive: true } },
      },
    });
    const before = await snapshot();
    await api.create(ids);
    const productIds = [productId, other.id];
    expect((await api.summaries({ productIds: [productId] }))[0].canPrepare).toBe(true);
    const initialPage = await api.catalogPage({
      page: 1,
      pageSize: 1,
      status: "all",
      refresh: true,
    });
    expect(initialPage.rows).toHaveLength(1);
    expect(initialPage.total).toBe(2);
    expect(initialPage.rows.every((row) => row.draftSummary === undefined)).toBe(true);
    const selection = await api.catalogSelection({
      snapshotId: initialPage.snapshotId,
      filters: { status: "all" },
      action: "prepare",
    });
    expect(selection.scope).toEqual({
      snapshotId: initialPage.snapshotId,
      selectionId: expect.any(String),
      filters: { status: "all" },
      count: 2,
    });
    expect(await readCatalogSelectionIds(scope, selection.scope!.selectionId)).toEqual(
      expect.arrayContaining(productIds),
    );
    const workspaceSelection = {
      snapshotId: selection.scope!.snapshotId,
      selectionId: selection.scope!.selectionId,
      filter: selection.scope!.filters,
      count: selection.scope!.count,
    };
    const workspaceInput = {
      selection: workspaceSelection,
      snapshotId: initialPage.snapshotId,
      search: "",
      filter: "all" as const,
      checkpoint: [],
      failures: [],
    };
    const firstWorkspacePage = await api.workspacePage({ ...workspaceInput, page: 1, pageSize: 1 });
    const secondWorkspacePage = await api.workspacePage({
      ...workspaceInput,
      page: 2,
      pageSize: 1,
    });
    expect(firstWorkspacePage).toMatchObject({ total: 2, draftCount: 1, prepareCount: 2 });
    expect(firstWorkspacePage.rows).toHaveLength(1);
    expect(secondWorkspacePage.rows).toHaveLength(1);
    expect(
      new Set([
        firstWorkspacePage.rows[0].product.productId,
        secondWorkspacePage.rows[0].product.productId,
      ]),
    ).toEqual(new Set(productIds));
    const searchedPage = await api.workspacePage({
      ...workspaceInput,
      search: "REFERENCE-2",
      page: 1,
      pageSize: 1,
    });
    expect(searchedPage.total).toBe(1);
    expect(searchedPage.rows[0].product.productId).toBe(other.id);
    expect(
      (await api.workspaceAction({ ...workspaceInput, action: "prepare", offset: 0 })).targets,
    ).toEqual(
      expect.arrayContaining([
        { productId, revision: 1 },
        { productId: other.id, revision: 0 },
      ]),
    );
    expect(
      (await api.workspacePage({ ...workspaceInput, filter: "absent", page: 1, pageSize: 1 }))
        .rows[0].product.productId,
    ).toBe(other.id);
    await expect(
      api.workspacePage({
        ...workspaceInput,
        selection: { ...workspaceSelection, count: 100 },
        page: 1,
        pageSize: 1,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const { report: initialPreview } = await readCatalogSnapshot(scope, initialPage.snapshotId);
    expect(
      initialPreview.rows.find((row) => row.productId === productId)?.draftSummary,
    ).toMatchObject({
      productId,
      canPrepare: true,
    });
    expect(initialPreview.rows.find((row) => row.productId === other.id)?.draftSummary).toBeNull();
    const targets = [
      { productId, revision: 1 },
      { productId: other.id, revision: 0 },
    ];
    await expect(
      api.prepare({ targets: [targets[0], { productId: "outside-scope", revision: 0 }] }),
    ).rejects.toThrow();
    expect((await api.get({ productId })).revision).toBe(1);
    expect(await api.prepare({ targets })).toEqual({ created: 1, updated: 1, filled: 2 });
    expect((await api.summaries({ productIds })).every((row) => !row.canPrepare)).toBe(true);
    const preparedPage = await api.catalogPage({
      page: 1,
      pageSize: 1,
      status: "all",
      refresh: true,
    });
    expect(
      await api.workspacePage({
        ...workspaceInput,
        snapshotId: preparedPage.snapshotId,
        page: 1,
        pageSize: 1,
      }),
    ).toMatchObject({ total: 2, draftCount: 2, prepareCount: 0 });
    const { report: preparedPreview } = await readCatalogSnapshot(scope, preparedPage.snapshotId);
    for (const summary of await api.summaries({ productIds }))
      expect(
        preparedPreview.rows.find((row) => row.productId === summary.productId)?.draftSummary,
      ).toEqual(summary);
    // Manufacturer sources use the exact catalogue model and may spell the
    // same brand in another alphabet. A distinct brand is still a conflict.
    const review = { brand: "OPPIO", checks: [], makerSource: "", categoryHint: "" };
    await prisma.mMarketDraft.updateMany({
      where: { productId, organizationId: org.id },
      data: { review },
    });
    const conflictRows = await api.summaries({ productIds });
    expect(conflictRows.find((row) => row.productId === productId)?.reference).toBeUndefined();
    await prisma.mMarketDraft.updateMany({
      where: { productId, organizationId: org.id },
      data: { review: { ...review, brand: "ORIO" } },
    });
    const rows = await api.summaries({ productIds });
    const current = rows.map(({ productId, revision }) => ({ productId, revision }));
    const references = rows.map(({ reference, productId }) => {
      expect(reference?.manufacturer).toBe("ОРИО");
      return {
        productId,
        sourceUrl: reference!.sourceUrl,
        color: reference!.color,
        variant: reference!.variant,
      };
    });
    expect(await api.prepare({ targets: current })).toEqual({ created: 0, updated: 0, filled: 0 });
    expect(await api.get({ productId })).toMatchObject({
      revision: 2,
      content: { model: "А-5007", color: "", manufacturer: "" },
      categoryCheck: false,
    });
    const input = {
      targets: current,
      references,
      manufacturer: "ОРИО",
      brand: "ОРИО",
      confirmed: true as const,
    };
    await expect(
      api.confirmManufacturer({
        ...input,
        references: [
          references[0],
          { ...references[1], sourceUrl: "https://example.invalid/other" },
        ],
      }),
    ).rejects.toThrow();
    expect(
      (await api.summaries({ productIds })).every((d) => d.missing.includes("manufacturer")),
    ).toBe(true);
    await expect(api.confirmManufacturer({ ...input, brand: "unrelated" })).rejects.toThrow();
    expect(await api.confirmManufacturer(input)).toEqual({ updated: 2 });
    await expect(api.prepare({ targets: current })).rejects.toThrow();
    for (const id of productIds) {
      const row = await api.get({ productId: id });
      expect(row.content).toMatchObject({ manufacturer: "ОРИО", color: "Белый" });
      expect(row.makerReference?.host).toBe("orio.ru");
    }
    const item = await api.get({ productId });
    await api.edit({
      productId,
      revision: item.revision,
      hash: item.hash,
      content: { ...item.content, description: "", color: "" },
    });
    expect(
      (await api.prepare({ targets: [{ productId, revision: item.revision + 1 }] })).filled,
    ).toBe(0);
    expect((await api.get({ productId })).content.description).toBe("");
    expect(provider).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });
  it("joins draft content with an unmarked retail price and all connected branches without writing", async () => {
    const { api, ids, adminUser, store, org, product } = await setup();
    const { previewDraftCatalog } = await import("@/server/services/mMarketDraftPreview");
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: null };
    const productId = product.id;
    const second = await prisma.store.create({
      data: { organizationId: org.id, code: "PRE-2", name: "Second" },
    });
    await prisma.mMarketBranchMapping.create({
      data: { orgId: org.id, storeId: second.id, mmarketBranchId: "202" },
    });
    await prisma.storeProduct.create({
      data: { organizationId: org.id, storeId: second.id, productId },
    });
    await prisma.inventorySnapshot.create({
      data: { productId, storeId: second.id, onHand: 13, onOrder: 0, allowNegativeStock: false },
    });
    await prisma.organization.update({
      where: { id: org.id },
      data: { retailWholesaleEnabled: true },
    });
    await prisma.storePriceTypes.createMany({
      data: [store, second].map((s) => ({
        organizationId: org.id,
        storeId: s.id,
        productId,
        retailPriceKgs: 125.45,
        wholesalePriceKgs: 75,
      })),
    });
    const photoUrl = "https://example.invalid/test.jpg";
    await prisma.product.update({
      where: { id: productId },
      data: { photoUrl, basePriceKgs: 103, name: "Фонарь А-16" },
    });
    expect((await api.preview()).rows[0].reasons).toContain("absent");
    await api.create(ids);
    const initial = await api.get({ productId });
    await api.edit({
      productId,
      revision: initial.revision,
      hash: initial.hash,
      categoryId: 4273,
      content: { ...suggestion, type: "Фонарь", category: "Фонари", manufacturer: "Test Factory" },
    });
    const before = await snapshot();
    const current = await previewDraftCatalog(scope);
    expect(current.report.passed).toBe(1);
    expect(current.report.stores).toHaveLength(2);
    expect(current.candidate?.products).toEqual([
      {
        sku: product.sku,
        name: "Фонарь А-16",
        price: 125.45,
        category: "Фонари",
        description: suggestion.description,
        images: [photoUrl],
        stock: [
          { quantity: 7, branch_id: "101" },
          { quantity: 13, branch_id: "202" },
        ],
        specs: { Тип: "Фонарь", Цвет: "Синий", Производители: "Test Factory", Модель: "A-16" },
      },
    ]);
    expect(await api.preview()).toEqual(current.report);
    const restricted = await previewDraftCatalog({ ...scope, storeIds: [store.id] });
    expect(restricted.report.limited).toBe(true);
    expect(restricted.candidate).toBeNull();
    expect(JSON.stringify(restricted.report)).not.toContain(second.id);
    expect(await snapshot()).toEqual(before);
    await prisma.storePriceTypes.updateMany({
      where: { storeId: second.id },
      data: { retailPriceKgs: 124 },
    });
    expect((await api.preview()).rows[0].reasons).toContain("priceConflict");
    await prisma.inventorySnapshot.updateMany({
      where: { storeId: second.id },
      data: { onHand: 2.5 },
    });
    expect((await api.preview()).rows[0].reasons).toContain("quantity");
    await prisma.product.update({
      where: { id: productId },
      data: { photoUrl: "https://example.invalid/new.jpg" },
    });
    expect((await api.preview()).rows[0].reasons).toContain("stale");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("blocks missing historical store listings even if the last item has no stock", async () => {
    const { api, org, store, product, staffUser } = await setup();
    await prisma.mMarketIncludedProduct.create({
      data: { orgId: org.id, storeId: store.id, productId: product.id, lastExportedAt: new Date() },
    });
    await prisma.inventorySnapshot.updateMany({
      where: { storeId: store.id },
      data: { onHand: 0 },
    });
    const before = await snapshot();
    expect(await api.preview()).toMatchObject({ rows: [], passed: 0, omitted: 1 });
    const full = await api.preview({ includeUnavailable: true });
    expect(full.rows[0]).toMatchObject({
      unavailable: [{ storeId: store.id, quantity: 0 }],
      stock: [],
      reasons: expect.arrayContaining(["unavailable"]),
    });
    expect(full.omitted).toBe(1);
    await api.create({ productIds: [product.id] });
    expect((await api.preview({ includeUnavailable: true })).passed).toBe(0);
    expect(await prisma.inventorySnapshot.findFirst()).toMatchObject({ onHand: 0 });
    await expect(callerFor(staffUser).drafts.preview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await snapshot()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("creates once, keeps edits, fills blanks only, never changes or sends the catalog", async () => {
    const { api, ids, product } = await setup();
    const before = await snapshot();
    const productId = product.id;
    expect(await api.create(ids)).toEqual({ created: 1 });
    const first = await api.get({ productId });
    const edit = {
      productId,
      revision: 1,
      hash: first.hash,
      content: { ...first.content, category: "Ручные инструменты" },
    };
    await api.edit(edit);
    await expect(api.edit(edit)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await api.create(ids)).toEqual({ created: 0 });
    expect(provider).not.toHaveBeenCalled();
    provider.mockResolvedValueOnce(responseFor({ ...suggestion, ...evidence }));
    await api.fill({ productId, revision: 2, allowProvider: true });
    const result = await api.get({ productId });
    expect(result.content).toEqual({
      ...suggestion,
      category: edit.content.category,
      manufacturer: "",
    });
    expect(result.missing).toEqual(["manufacturer"]);
    expect(result.review?.filled).toEqual(["description", "type", "color", "model"]);
    await expect(api.fill({ productId, revision: 3, allowProvider: true })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await api.edit({
      productId,
      revision: result.revision,
      hash: result.hash,
      content: { ...result.content, color: "Красный" },
    });
    expect((await api.get({ productId })).review?.filled).toEqual(["description", "type", "model"]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });
  it("rejects unmapped, foreign, restricted and injected targets without partial writes", async () => {
    const { api, ids, staffUser, product, store } = await setup();
    await expect(callerFor(staffUser).drafts.list(ids)).rejects.toThrow();
    await expect(callerFor(staffUser).drafts.summaries(ids)).rejects.toThrow();
    await expect(api.summaries(ids)).resolves.toEqual([]);
    await expect(api.summaries({ productIds: [product.id, "foreign"] })).rejects.toThrow();
    await expect(api.create({ productIds: [product.id, "foreign"] })).rejects.toThrow();
    await expect(api.create({ ...ids, price: 0 } as typeof ids)).rejects.toThrow();
    await prisma.storeProduct.updateMany({
      where: { storeId: store.id },
      data: { isActive: false },
    });
    await expect(api.create(ids)).rejects.toThrow();
    expect(await prisma.mMarketDraft.count()).toBe(0);
  });
  it("rechecks consent on every call, and refuses a missing explicit opt-in", async () => {
    const { api, ids, product, adminUser } = await setup();
    await api.create(ids);
    const target = { productId: product.id, revision: 1, allowProvider: true as const };
    await expect(
      api.fill({ ...target, allowProvider: false } as unknown as typeof target),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await prisma.user.update({
      where: { id: adminUser.id },
      data: { aiConsentRevokedAt: new Date() },
    });
    await expect(api.fill(target)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(provider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect((await api.get({ productId: product.id })).revision).toBe(1);
  });
  it("prevents reading or preparing another organization's mapped product", async () => {
    const { api, ids, org } = await setup();
    const other = await prisma.organization.create({
      data: { name: "Isolated company", plan: "ENTERPRISE" },
    });
    const otherStore = await prisma.store.create({
      data: { organizationId: other.id, code: "OTH", name: "Other branch" },
    });
    const unit = await prisma.unit.create({
      data: { organizationId: other.id, code: "pcs", labelRu: "шт", labelKg: "даана" },
    });
    const foreign = await prisma.product.create({
      data: {
        organizationId: other.id,
        sku: "FOREIGN-ONLY",
        name: "Test item",
        unit: unit.code,
        baseUnitId: unit.id,
      },
    });
    await prisma.storeProduct.create({
      data: { storeId: otherStore.id, productId: foreign.id, organizationId: other.id },
    });
    await prisma.mMarketBranchMapping.create({
      data: { storeId: otherStore.id, orgId: other.id, mmarketBranchId: "TEST-2" },
    });
    await expect(api.list({ productIds: [foreign.id] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(api.create({ productIds: [...ids.productIds, foreign.id] })).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    expect(await prisma.mMarketDraft.count({ where: { organizationId: org.id } })).toBe(0);
  });
  it("reserves the draft before requesting inference and lets a manual save win", async () => {
    const { api, ids, product } = await setup();
    await api.create(ids);
    const productId = product.id;
    const target = { productId, revision: 1, allowProvider: true as const };
    let complete!: (value: Response) => void;
    provider.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve;
        }),
    );
    const pending = api.fill(target);
    await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
    await expect(api.fill(target)).rejects.toMatchObject({ code: "CONFLICT" });
    const original = await api.get({ productId });
    const content = { ...original.content, category: "Сохранено вручную" };
    await api.edit({ productId, hash: original.hash, content, revision: 1 });
    complete(responseFor({ ...suggestion, ...evidence }));
    await expect(pending).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await api.get({ productId })).content).toEqual(content);
    expect(provider).toHaveBeenCalledOnce();
  });

  it("keeps malformed suggestions out, supports retry and detects a changed source", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await api.create(ids);
    provider.mockResolvedValueOnce(responseFor({ ...suggestion, ...evidence, onHand: 0 }));
    const target = { productId, revision: 1, allowProvider: true as const };
    await expect(api.fill(target)).rejects.toThrow();
    expect((await api.get({ productId })).revision).toBe(1);
    await prisma.product.update({ where: { id: productId }, data: { name: "Другой товар" } });
    expect((await api.list(ids))[0].stale).toBe(true);
    await expect(api.fill(target)).rejects.toThrow();
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("uses only complete local templates and keeps review separate from a normal save", async () => {
    const { api, ids, product, org } = await setup();
    const productId = product.id;
    const { MMARKET_BASE_TEMPLATE_DEFINITIONS: defs } =
      await import("@/server/services/mMarketCatalogFields");
    for (const d of defs) {
      await prisma.attributeDefinition.create({ data: { organizationId: org.id, ...d } });
      await prisma.categoryAttributeTemplate.create({
        data: { organizationId: org.id, category: "Дрели", attributeKey: d.key },
      });
    }
    await prisma.categoryAttributeTemplate.create({
      data: { organizationId: org.id, category: "Дрели ручные", attributeKey: defs[0].key },
    });
    const name = "Дрель AX-78 600 Вт";
    await prisma.product.update({
      where: { id: productId },
      data: { name, photoUrl: "https://images.example.test/one.jpg" },
    });
    const before = await snapshot();
    await api.create(ids);
    provider.mockResolvedValueOnce(
      responseFor({
        ...suggestion,
        ...evidence,
        type: "Дрель",
        category: "Дрель",
        model: "AX-78",
        label: "AX-78 900W",
        rating: "900 W",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    const request = JSON.stringify(provider.mock.calls[0][1]);
    expect(request).not.toContain(name);
    expect(request).not.toContain("images.example.test");
    expect(request).toContain("input_image");
    const item = await api.get({ productId });
    expect(item.categories).toContain("Дрели");
    expect(item.categories).not.toContain("Дрели ручные");
    expect(item.content).toMatchObject({ category: "Дрели", description: "", manufacturer: "" });
    expect(item.review?.checks).toEqual([{ kind: "rating", title: "600 W", photo: "900 W" }]);
    const change = {
      productId,
      revision: 2,
      hash: item.hash,
      content: { ...suggestion, category: "Дрели" },
    };
    await api.edit(change);
    expect((await api.list(ids))[0]).toMatchObject({
      photoCheck: true,
      missing: [],
      // A local template alone cannot establish a public catalog match.
      categoryCheck: true,
      templateCheck: false,
    });
    await api.edit({ ...change, revision: 3, photoVerified: true });
    expect((await api.list(ids))[0].photoCheck).toBe(false);
    expect(await snapshot()).toEqual(before);
    await prisma.product.update({
      where: { id: productId },
      data: { photoUrl: "https://images.example.test/two.jpg" },
    });
    expect((await api.list(ids))[0].stale).toBe(true);
    await expect(api.edit({ ...change, revision: 4, photoVerified: true })).rejects.toThrow();
  });
  it("uses the listing title for category matching and rejects a shared source identity for custom titles", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await api.create(ids);
    const item = await api.get({ productId });
    await api.edit({
      productId,
      revision: item.revision,
      hash: item.hash,
      listing: { listingTitle: "Сверло по бетону A-16 NORTH", photoUrls: [] },
      content: { ...item.content, type: "Сверло", model: "A-16", color: "Серый" },
    });
    const updated = await api.get({ productId });
    expect(updated.brand).toBe("NORTH");
    expect(
      await api.matchCategories({ targets: [{ productId, revision: updated.revision }] }),
    ).toEqual({ updated: 1 });
    expect((await api.get({ productId })).categoryOption?.id).toBe(3905);
    expect(await api.matches()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("checks the marketplace title against the photo and keeps unresolved checks until a separate save", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Дрель AX-78 900 Вт SOUTH", photoUrl: "https://images.example.test/one.jpg" },
    });
    const before = await snapshot();
    await api.create(ids);
    const initial = await api.get({ productId });
    const listing = { listingTitle: "Дрель AX-78 600 Вт NORTH", photoUrls: [] };
    await api.edit({
      productId,
      revision: initial.revision,
      hash: initial.hash,
      content: initial.content,
      listing,
    });
    expect((await api.get({ productId })).brand).toBe("NORTH");
    provider.mockResolvedValueOnce(
      responseFor({
        ...suggestion,
        ...evidence,
        type: "Дрель",
        category: "Дрель",
        model: "AX-78",
        label: "AX-78 900W",
        rating: "900 W",
      }),
    );
    await api.fill({ productId, revision: 2, allowProvider: true });
    const item = await api.get({ productId });
    const rating = { kind: "rating", title: "600 W", photo: "900 W" };
    expect(item.review?.checks).toEqual([rating]);
    expect(item.photoCheck).toBe(true);
    expect((await api.preview()).rows[0]).toMatchObject({
      name: listing.listingTitle,
      reasons: expect.arrayContaining(["photoCheck"]),
    });
    const change = {
      productId,
      revision: item.revision,
      hash: item.hash,
      content: item.content,
      listing: {
        listingTitle: "Дрель AX-78 900 Вт EAST",
        photoUrls: ["https://images.example.test/two.jpg"],
      },
    };
    await expect(api.edit({ ...change, photoVerified: true })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await api.edit(change);
    const pending = await api.get({ productId });
    expect(pending.review?.checks).toContainEqual(rating);
    expect(pending.brand).toBe("EAST");
    await api.edit({ ...change, revision: pending.revision, photoVerified: true });
    const verified = await api.get({ productId });
    expect(verified.photoCheck).toBe(false);
    await api.edit({
      ...change,
      revision: verified.revision,
      listing: { ...change.listing, listingTitle: listing.listingTitle },
    });
    expect((await api.get({ productId })).photoCheck).toBe(true);
    expect(await snapshot()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not silently fall back to text when a selected photo fails", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { photoUrl: "https://images.example.test/broken.jpg" },
    });
    await api.create(ids);
    await expect(api.fill({ productId, revision: 1, allowProvider: true })).rejects.toThrow();
    expect(provider).not.toHaveBeenCalled();
    expect(await api.get({ productId })).toMatchObject({ revision: 1, aiUsed: false });
  });

  it("keeps legacy manual drafts usable, never trusts old AI evidence and detects a changed photo during inference", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    const where = { id: productId };
    await prisma.product.update({
      where,
      data: { photoUrl: "https://images.example.test/one.jpg" },
    });
    const legacy = await prisma.product.findUniqueOrThrow({
      where,
      select: {
        id: true,
        sku: true,
        name: true,
        category: true,
        description: true,
        attributeValues: { select: { key: true, value: true } },
      },
    });
    await api.create(ids);
    const sourceHash = createHash("sha256").update(JSON.stringify(legacy)).digest("hex");
    await prisma.mMarketDraft.updateMany({ where: { productId }, data: { sourceHash } });
    expect((await api.list(ids))[0].stale).toBe(false);
    await prisma.mMarketDraft.updateMany({ where: { productId }, data: { aiAt: new Date() } });
    expect((await api.list(ids))[0].stale).toBe(true);
    await prisma.mMarketDraft.updateMany({ where: { productId }, data: { aiAt: null } });
    provider.mockImplementationOnce(async () => {
      await prisma.product.update({
        where,
        data: { photoUrl: "https://images.example.test/two.jpg" },
      });
      return responseFor({ ...suggestion, ...evidence });
    });
    await expect(api.fill({ productId, revision: 1, allowProvider: true })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await api.get({ productId })).toMatchObject({ revision: 1, aiUsed: false });
    expect(provider).toHaveBeenCalledOnce();
  });

  it("confirms only the named brand on selected draft revisions, never touching stock or existing values", async () => {
    const { api, org, store, product, adminUser, staffUser } = await setup();
    const productIds: string[] = [];
    for (const [n, brand] of ["NORTH", "NORTH", "NORTH", "SOUTH", "NORTH", "NORTH"].entries()) {
      const item = await prisma.product.create({
        data: {
          organizationId: org.id,
          sku: "MAKER-" + n,
          name: "Прожектор 45Вт " + brand,
          unit: product.unit,
          baseUnitId: product.baseUnitId,
        },
      });
      productIds.push(item.id);
      await prisma.storeProduct.create({
        data: { storeId: store.id, productId: item.id, organizationId: org.id },
      });
    }
    await api.create({ productIds });
    await prisma.mMarketDraft.updateMany({
      where: { productId: productIds[4] },
      data: { manufacturer: "Existing" },
    });
    await prisma.mMarketDraft.updateMany({
      where: { productId: productIds[5] },
      data: {
        review: {
          brand: "NORTH",
          makerSource: "",
          categoryHint: "",
          checks: [{ kind: "rating", title: "20 W", photo: "30 W" }],
        },
      },
    });
    const targets = productIds.map((productId) => ({ productId, revision: 1 }));
    const request = {
      brand: "north",
      manufacturer: "Factory One",
      confirmed: true as const,
      targets: targets.slice(0, 2),
    };
    const before = await snapshot();
    expect((await api.list({ productIds })).filter((r) => r.canConfirmMaker)).toHaveLength(4);
    for (const bad of [
      targets[0],
      targets[3],
      targets[4],
      targets[5],
      { ...targets[1], revision: 2 },
      { ...targets[0], productId: "other-org" },
    ]) {
      await expect(
        api.confirmManufacturer({ ...request, targets: [targets[0], bad] }),
      ).rejects.toThrow();
    }
    await expect(callerFor(staffUser).drafts.confirmManufacturer(request)).rejects.toThrow();
    await expect(
      api.confirmManufacturer({ ...request, confirmed: false } as unknown as typeof request),
    ).rejects.toThrow();
    await expect(
      api.confirmManufacturer({ ...request, price: 1 } as typeof request),
    ).rejects.toThrow();
    expect((await api.get({ productId: productIds[0] })).content.manufacturer).toBe("");
    expect(await api.confirmManufacturer(request)).toEqual({ updated: 2 });
    await expect(api.confirmManufacturer(request)).rejects.toThrow();
    const all = await prisma.mMarketDraft.findMany();
    expect(all.filter((r) => r.manufacturer === "Factory One")).toHaveLength(2);
    expect(all.find((r) => r.productId === productIds[0])?.makerConfirmation).toMatchObject({
      by: adminUser.id,
      brand: "NORTH",
    });
    expect(all.find((r) => r.productId === productIds[4])?.manufacturer).toBe("Existing");
    expect(all.find((r) => r.productId === productIds[2])?.manufacturer).toBe("");
    const branded = { ...request, targets: [targets[2]], useBrand: true as const };
    await expect(api.confirmManufacturer(branded)).rejects.toThrow();
    const verified = { ...branded, manufacturer: "NORTH" };
    expect(await api.confirmManufacturer(verified)).toEqual({ updated: 1 });
    await expect(api.confirmManufacturer(verified)).rejects.toThrow();
    expect(
      (await prisma.mMarketDraft.findFirstOrThrow({ where: { productId: productIds[2] } }))
        .makerConfirmation,
    ).toMatchObject({ kind: "confirmed-brand", brand: "NORTH", by: adminUser.id });
    expect(await snapshot()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("resolves a new draft with an internal store label without replacing the original category", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Розетка PROCLASS T-03N", category: "Мой склад" },
    });
    const before = await snapshot();
    await api.create(ids);
    provider.mockResolvedValueOnce(
      responseFor({
        ...suggestion,
        ...evidence,
        category: "Розетки",
        type: "розетка",
        model: "T-03N",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    expect((await api.get({ productId })).categoryOption?.name).toBe("Розетки");
    expect(await snapshot()).toEqual(before);
  });
  it("fills blank fields after brand-only confirmation and preserves that proof", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Заливной шланг ПЗ-300 ACME", category: null },
    });
    const before = await snapshot();
    await api.create(ids);
    const hint = "шланг для стиральной машины";
    const observation = {
      category: hint,
      type: "шланг",
      brand: "",
      manufacturer: "",
      makerSource: "",
      model: "",
      label: "",
      color: "серый",
      description: "Заливной шланг для подачи воды в стиральную машину.",
      rating: "",
      overlay: "none",
    };
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: {
        revision: 2,
        aiAt: new Date(),
        category: "",
        categoryId: null,
        type: "Заливной шланг",
        model: "ПЗ-300",
        manufacturer: "",
        review: {
          aiRevision: 2,
          analysisVersion: MMARKET_PHOTO_ANALYSIS_VERSION - 1,
          brand: "ACME",
          makerSource: "",
          categoryHint: hint,
          checks: [],
          photoObservation: observation,
        },
      },
    });
    await api.confirmManufacturer({
      brand: "ACME",
      manufacturer: "ACME",
      confirmed: true,
      useBrand: true,
      targets: [{ productId, revision: 2 }],
    });
    const saved = () => prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    const proof = (await saved()).makerConfirmation;
    expect((await api.list(ids))[0].canPrepare).toBe(true);
    expect(await api.prepare({ targets: [{ productId, revision: 3 }] })).toMatchObject({
      updated: 1,
    });
    expect(await saved()).toMatchObject({
      makerConfirmation: proof,
      manufacturer: "ACME",
      model: "ПЗ-300",
      categoryId: 3087,
      revision: 4,
    });
    expect(await api.prepare({ targets: [{ productId, revision: 4 }] })).toMatchObject({
      updated: 0,
    });
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("matches an inherited category using type evidence but never overwrites a manual label", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Розетка PROCLASS T-03N", category: "Мой склад" },
    });
    const before = await snapshot();
    await api.create(ids);
    await prisma.mMarketDraft.updateMany({ where: { productId }, data: { type: "розетка" } });
    expect((await api.list(ids))[0].canMatchCategory).toBe(true);
    expect(await api.matchCategories({ targets: [{ productId, revision: 1 }] })).toEqual({
      updated: 1,
    });
    const saved = await api.get({ productId });
    expect(saved.categoryOption?.id).toBe(3882);
    await api.edit({
      productId,
      revision: saved.revision,
      hash: saved.hash,
      categoryId: null,
      content: { ...saved.content, category: "Мой склад" },
    });
    expect((await api.list(ids))[0].canMatchCategory).toBe(false);
    expect(await api.matchCategories({ targets: [{ productId, revision: 3 }] })).toEqual({
      updated: 0,
    });
    expect((await api.get({ productId })).content.category).toBe("Мой склад");
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
  });
  it("fills the marketplace producer from readable brand evidence without declaring a factory", async () => {
    const { api, ids, product } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Отвёртка A-16 ACME", photoUrl: "https://images.example.test/brand.jpg" },
    });
    const before = await snapshot();
    await api.create(ids);
    provider.mockResolvedValueOnce(
      responseFor({
        ...suggestion,
        ...evidence,
        manufacturer: "",
        brand: "ACME",
        label: "ACME A-16",
      }),
    );
    await api.fill({ productId, revision: 1, allowProvider: true });
    const item = await api.get({ productId });
    expect(item.content.manufacturer).toBe("ACME");
    expect(item.review).toMatchObject({
      brand: "ACME",
      makerKind: "label-brand",
      makerSource: "",
      checks: [],
    });
    expect(item.makerReference).toBeNull();
    expect((await api.list(ids))[0].missing).not.toContain("manufacturer");
    expect(await snapshot()).toEqual(before);
    expect(provider).toHaveBeenCalledOnce();
  });
  it.each(["Электрика", "Освещение"])(
    "requires an explicit choice for %s, including a legacy automatic leaf",
    async (category) => {
      const { api, product, ids } = await setup();
      const productId = product.id;
      const chosen = (await api.categories()).find((c) => c.name === category)!;
      await prisma.product.update({ where: { id: productId }, data: { category } });
      const before = await snapshot();
      await api.create(ids);
      expect(
        (await prisma.mMarketDraft.findFirstOrThrow({ where: { productId } })).categoryId,
      ).toBeNull();
      await prisma.mMarketDraft.updateMany({
        where: { productId },
        data: { categoryId: chosen.id },
      });
      expect((await api.list(ids))[0].categoryCheck).toBe(true);
      const draft = await api.get({ productId });
      expect(draft.categoryOption).toBeNull();
      await api.edit({
        productId,
        revision: draft.revision,
        hash: draft.hash,
        content: draft.content,
        categoryId: chosen.id,
      });
      expect((await api.get({ productId })).categoryOption).toEqual(chosen);
      expect((await api.list(ids))[0].categoryCheck).toBe(false);
      expect(await snapshot()).toEqual(before);
    },
  );
  it("reconciles a local label preserved only on the imported first draft revision", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Розетка PROCLASS T-03N", category: null },
    });
    await api.create(ids);
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: { category: "Электрика", type: "розетка" },
    });
    expect((await api.list(ids))[0]).toMatchObject({ categoryCheck: true, canMatchCategory: true });
    expect(await api.matchCategories({ targets: [{ productId, revision: 1 }] })).toEqual({
      updated: 1,
    });
    expect((await api.get({ productId })).categoryOption?.id).toBe(3882);
  });
  it("fills a saved blank from the public tree, preserves review and rejects mismatched IDs", async () => {
    const { api, product, ids } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Строительный уровень 700мм" },
    });
    const before = await snapshot();
    await api.create(ids);
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: {
        type: "строительный уровень",
        aiAt: new Date(),
        review: {
          brand: "ABC",
          makerSource: "",
          categoryHint: "уровень",
          checks: [{ kind: "rating", title: "700 mm", photo: "500 mm" }],
        },
      },
    });
    const choices = await api.categories();
    expect(choices.length).toBeGreaterThan(1200);
    const choice = choices.find((c) => c.name === "Строительные уровни")!;
    const targets = [{ productId, revision: 1 }];
    expect(await api.matchCategories({ targets })).toEqual({ updated: 1 });
    const item = await api.get({ productId });
    expect(item.categoryOption).toEqual(choice);
    expect(item).toMatchObject({
      categoryCheck: false,
      templateCheck: false,
      photoCheck: true,
      revision: 2,
    });
    await expect(api.matchCategories({ targets })).rejects.toThrow();
    await expect(
      api.edit({
        productId,
        revision: 2,
        content: item.content,
        hash: item.hash,
        categoryId: choices.find((c) => c.name !== "Строительные уровни")!.id,
      }),
    ).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("confirms an explicit category only for exact unchanged unresolved hint and type groups", async () => {
    const { api, product, org, store } = await setup();
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: { name: "Ремкомплект насоса Q-1" },
    });
    const other = await prisma.product.create({
      data: {
        organizationId: org.id,
        name: "Ремкомплект насоса Q-2",
        sku: "CATEGORY-GROUP-2",
        unit: product.unit,
        baseUnitId: product.baseUnitId,
        storeProducts: { create: { organizationId: org.id, storeId: store.id, isActive: true } },
      },
    });
    const productIds = [productId, other.id];
    const before = await snapshot();
    await api.create({ productIds });
    const review = {
      brand: "ABC",
      makerSource: "",
      categoryHint: "Комплект уплотнений",
      checks: [],
    };
    const fields = {
      category: "",
      categoryId: null,
      type: "Комплект прокладок",
      model: "Q",
      color: "Синий",
      description: "Комплект деталей для ремонта насоса с сохранением исходных размеров.",
      aiAt: new Date(),
      aiLeaseUntil: null,
      review,
    };
    await prisma.mMarketDraft.updateMany({
      where: { productId: { in: productIds } },
      data: fields,
    });
    await prisma.mMarketDraft.updateMany({
      where: { productId: other.id },
      data: {
        type: "  комплект   прокладок ",
        review: { ...review, categoryHint: "КОМПЛЕКТ УПЛОТНЕНИЙ" },
      },
    });
    const rows = await api.summaries({ productIds });
    expect(rows).toHaveLength(2);
    const group = rows[0].categoryGroup!;
    expect(group.label).toBe("комплект уплотнений · комплект прокладок");
    expect(rows.every((row) => row.categoryCheck && row.categoryGroup?.key === group.key)).toBe(
      true,
    );
    const targets = rows.map(({ productId, revision }) => ({ productId, revision }));
    const category = (await api.categories()).find((choice) => choice.id === 3932)!;
    const input = {
      groupKey: group.key,
      categoryId: category.id,
      confirmed: true as const,
      targets,
    };
    const originalDraft = await prisma.mMarketDraft.findFirstOrThrow({
      where: { productId: other.id },
    });
    await expect(api.confirmCategory({ ...input, categoryId: 99999999 })).rejects.toThrow();
    await expect(api.confirmCategory({ ...input, groupKey: "0".repeat(64) })).rejects.toThrow();
    await expect(
      api.confirmCategory({
        ...input,
        targets: [...targets, { productId: "outside", revision: 1 }],
      }),
    ).rejects.toThrow();
    await expect(
      api.confirmCategory({ ...input, targets: [targets[0], { ...targets[1], revision: 2 }] }),
    ).rejects.toThrow();

    // Recomputing the group inside the transaction also rejects a newly acquired
    // lease, different type, unresolved check, explicit review or generic hint.
    for (const changed of [
      { type: "Комплект креплений" },
      { review: { ...review, categoryHint: "Товары" } },
      { review: { ...review, categoryHint: "" } },
      { review: { ...review, checks: [{ kind: "model", title: "Q", photo: "Q-2" }] } },
      { review: { ...review, verified: { userId: "reviewer", at: new Date().toISOString() } } },
      { aiLeaseUntil: new Date(Date.now() + 60000) },
      { category: category.name, categoryId: category.id },
      { sourceHash: "0".repeat(64) },
      { makerConfirmation: { brand: "ABC", manufacturer: "ABC Factory" } },
    ]) {
      await prisma.mMarketDraft.updateMany({
        where: { productId: other.id },
        data: {
          ...fields,
          sourceHash: originalDraft.sourceHash,
          makerConfirmation: Prisma.DbNull,
          ...changed,
        },
      });
      await expect(api.confirmCategory(input)).rejects.toThrow();
      expect((await api.get({ productId })).revision).toBe(1);
    }
    await prisma.mMarketDraft.updateMany({
      where: { productId: other.id },
      data: { ...fields, sourceHash: originalDraft.sourceHash, makerConfirmation: Prisma.DbNull },
    });
    const savedBefore = await prisma.mMarketDraft.findMany({
      where: { productId: { in: productIds } },
      orderBy: { productId: "asc" },
    });
    expect(await api.confirmCategory(input)).toEqual({ updated: 2 });
    const savedAfter = await prisma.mMarketDraft.findMany({
      where: { productId: { in: productIds } },
      orderBy: { productId: "asc" },
    });
    for (let i = 0; i < savedAfter.length; i++) {
      expect(savedAfter[i]).toEqual({
        ...savedBefore[i],
        revision: 2,
        category: category.name,
        categoryId: category.id,
        updatedAt: expect.any(Date),
      });
    }
    expect((await api.summaries({ productIds })).every((row) => !row.categoryGroup)).toBe(true);
    await expect(api.confirmCategory(input)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("supports the base specs for every public leaf without populating fields or changing organization settings", async () => {
    const { api, ids, product, org } = await setup();
    const { draftSpecTemplates } = await import("@/server/services/mMarketDraftTemplates");
    const productId = product.id;
    expect(draftSpecTemplates.map((t) => t.category.id)).toEqual([
      3016, 4037, 3882, 3927, 4273, 2952, 3018, 3019, 3087, 3195, 3883, 3887, 3888, 3889, 3890,
      3894, 3903, 3904, 3905, 3906, 3907, 3908, 3913, 3914, 3916, 3917, 3918, 3919, 3920, 3922,
      3923, 3929, 3931, 3932, 3935, 3936, 3939, 3940, 3946, 3947, 3948, 3949, 3950, 3951, 3997,
      3998, 3999, 4032, 4082, 4513, 4542, 4550,
    ]);
    const before = await snapshot();
    const templates = await prisma.categoryAttributeTemplate.findMany();
    await api.create(ids);
    for (const { category, fields } of draftSpecTemplates) {
      expect(fields.map((f) => f.labelRu)).toEqual(["Тип", "Цвет", "Производители", "Модель"]);
      const { revision, hash, content } = await api.get({ productId });
      await api.edit({
        productId,
        revision,
        hash,
        categoryId: category.id,
        content: { ...content, category: category.name },
      });
      const [row] = await api.list(ids);
      expect(row).toMatchObject({
        templateCheck: false,
        categoryCheck: false,
        missing: ["description", "type", "color", "manufacturer", "model"],
      });
      expect((await api.get({ productId })).categories).toContain(category.name);
    }
    expect(await prisma.categoryAttributeTemplate.findMany()).toEqual(templates);
    expect(await snapshot()).toEqual(before);
    const active = await api.get({ productId });
    await api.edit({
      productId,
      revision: active.revision,
      hash: active.hash,
      categoryId: 4273,
      content: { ...active.content, category: "Фонари" },
    });
    const def = draftSpecTemplates[0].fields[0];
    const saved = await prisma.attributeDefinition.create({
      data: { organizationId: org.id, ...def },
    });
    await prisma.categoryAttributeTemplate.create({
      data: { organizationId: org.id, category: "Фонари", attributeKey: def.key },
    });
    expect((await api.get({ productId })).templateCheck).toBe(false);
    await prisma.attributeDefinition.update({ where: { id: saved.id }, data: { isActive: false } });
    expect((await api.list(ids))[0].templateCheck).toBe(false);
    const otherLeaf = (await api.categories()).find(
      (choice) => !draftSpecTemplates.some((template) => template.category.id === choice.id),
    )!;
    const current = await api.get({ productId });
    await api.edit({
      productId,
      revision: current.revision,
      hash: current.hash,
      categoryId: otherLeaf.id,
      content: { ...current.content, category: otherLeaf.name },
    });
    expect((await api.get({ productId })).categories).toContain(otherLeaf.name);
    expect((await api.list(ids))[0]).toMatchObject({ categoryCheck: false, templateCheck: false });
    expect(
      await prisma.categoryAttributeTemplate.count({ where: { organizationId: org.id } }),
    ).toBe(templates.filter((entry) => entry.organizationId === org.id).length + 1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps independently reviewed evidence on a single current model and invalidates it on edit", async () => {
    const { api, ids, product, org, adminUser, store } = await setup();
    const { confirmDraftManufacturer } = await import("@/server/services/mMarketDrafts");
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: [store.id] };
    const productId = product.id;
    await prisma.product.update({
      where: { id: productId },
      data: {
        name: "Прожектор NORTH AA-121 12 Вт",
        category: "Прожекторы",
        photoUrl: "https://example.invalid/aa121.jpg",
      },
    });
    const before = await snapshot();
    await api.create(ids);
    await prisma.mMarketDraft.updateMany({
      where: { productId },
      data: {
        model: "AA-121",
        review: { brand: "NORTH", makerSource: "", categoryHint: "", checks: [] },
      },
    });
    const initial = await api.get({ productId });
    const targets = [{ productId, revision: initial.revision }];
    const input = {
      targets,
      brand: "NORTH",
      manufacturer: "Test Factory",
      confirmed: true as const,
    };
    const ref = {
      sourceUrl: "https://example.invalid/aa121",
      sourceHash: initial.hash,
      categoryId: 4037,
      model: "AA-121",
      variant: "12 W",
    };
    for (const bad of [
      { categoryId: 3882 },
      { model: "AA-123" },
      { sourceHash: "old" },
      { variant: "" },
      { sourceUrl: "https://user:password@example.invalid/item" },
      { sourceUrl: "https://example.invalid/a?key=fake" },
    ]) {
      await expect(confirmDraftManufacturer(scope, input, { ...ref, ...bad })).rejects.toThrow();
    }
    await expect(
      confirmDraftManufacturer(scope, { ...input, targets: [...targets, ...targets] }, ref),
    ).rejects.toThrow();
    await expect(
      api.confirmManufacturer({ ...input, entry: ref } as typeof input),
    ).rejects.toThrow();
    expect(await confirmDraftManufacturer(scope, input, ref)).toEqual({ updated: 1 });
    const record = () => prisma.mMarketDraft.findFirstOrThrow({ where: { productId } });
    expect((await record()).makerConfirmation).toMatchObject({
      catalogue: ref,
      by: adminUser.id,
      brand: "NORTH",
    });
    const item = await api.get({ productId });
    expect(item.makerReference).toEqual({ href: ref.sourceUrl, host: "example.invalid" });
    await api.edit({
      productId,
      revision: item.revision,
      hash: item.hash,
      content: { ...item.content, model: "AA-122" },
    });
    expect((await record()).makerConfirmation).toBeNull();
    const changed = await api.get({ productId });
    expect(changed).toMatchObject({
      makerReference: null,
      photoCheck: true,
      content: { model: "AA-122", manufacturer: "Test Factory" },
    });
    expect((await api.preview()).rows[0].reasons).toContain("photoCheck");
    const verify = {
      productId,
      hash: changed.hash,
      revision: changed.revision,
      content: changed.content,
      photoVerified: true,
    };
    await expect(
      api.edit({ ...verify, content: { ...changed.content, model: "AA-123" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await api.edit(verify);
    const verified = await api.get({ productId });
    expect(verified.photoCheck).toBe(false);
    await api.edit({
      productId,
      revision: verified.revision,
      hash: verified.hash,
      content: { ...verified.content, color: "Синий" },
    });
    expect((await api.get({ productId })).photoCheck).toBe(true);
    expect(await snapshot()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("suggests verified sources only for exact variants and keeps evidence and photo review in drafts", async () => {
    const { api, org, product, store, adminUser, staffUser } = await setup();
    const { draftMatches } = await import("@/server/services/mMarketDrafts");
    const scope = { organizationId: org.id, userId: adminUser.id, storeIds: [store.id] };
    const ids: string[] = [];
    for (const [i, power] of [12, 12, 24, 12].entries()) {
      const item = await prisma.product.create({
        data: {
          sku: "SOURCE-" + i,
          organizationId: org.id,
          unit: product.unit,
          baseUnitId: product.baseUnitId,
          category: "Прожекторы",
          name: "Прожектор NORTH AA-121 " + power + " Вт",
          photoUrl: i === 0 ? "https://example.invalid/a.jpg" : null,
        },
      });
      ids.push(item.id);
      await prisma.storeProduct.create({
        data: { storeId: store.id, organizationId: org.id, productId: item.id },
      });
    }
    await api.create({ productIds: ids });
    const review = { brand: "NORTH", makerSource: "", categoryHint: "", checks: [] };
    await prisma.mMarketDraft.updateMany({
      where: { productId: { in: ids } },
      data: { model: "AA-121", color: "black", type: "light", review },
    });
    await prisma.mMarketDraft.updateMany({
      where: { productId: ids[3] },
      data: { review: { ...review, checks: [{ kind: "rating", title: "12 W", photo: "20 W" }] } },
    });
    const before = await snapshot();
    const first = await api.get({ productId: ids[0] });
    const reference = {
      sourceUrl: "https://example.invalid/aa121",
      variant: "12 W",
      confirmed: true as const,
    };
    const input = {
      productId: ids[0],
      revision: first.revision,
      hash: first.hash,
      content: { ...first.content, manufacturer: "Example Ltd" },
      reference,
    };
    await expect(
      api.edit({ ...input, content: { ...input.content, model: "AA-123" } }),
    ).rejects.toThrow();
    await expect(
      api.edit({ ...input, reference: { ...reference, confirmed: false as unknown as true } }),
    ).rejects.toThrow();
    await api.edit(input);
    await expect(api.edit(input)).rejects.toThrow();
    await expect(callerFor(staffUser).drafts.matches()).rejects.toThrow();
    expect(await draftMatches({ ...scope, storeIds: [] })).toEqual([]);
    const found = await api.matches();
    const second = found.find((x) => x.productId === ids[1])!;
    expect(second.maker).toMatchObject({
      manufacturer: "Example Ltd",
      variant: "12 W",
      sourceUrl: reference.sourceUrl,
    });
    expect(second.photo?.sku).toBe("SOURCE-0");
    expect(found.find((x) => x.productId === ids[2])?.maker).toBeUndefined();
    expect(found.find((x) => x.productId === ids[2])?.photo).toBeUndefined();
    expect(found.find((x) => x.productId === ids[3])?.maker).toBeUndefined();
    const empty = await api.get({ productId: ids[1] });
    expect(empty.content.manufacturer).toBe("");
    await api.edit({
      productId: ids[1],
      revision: empty.revision,
      hash: empty.hash,
      content: empty.content,
      listing: { listingTitle: "", photoUrls: [second.photo!.url] },
    });
    const changed = await api.get({ productId: ids[1] });
    expect(changed.photoCheck).toBe(true);
    await expect(
      api.fill({ productId: ids[1], revision: changed.revision, allowProvider: true }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(changed.photoMissing).toBe(false);
    expect(changed.content.manufacturer).toBe("");
    const saved = await api.get({ productId: ids[0] });
    await api.edit({
      productId: ids[0],
      revision: saved.revision,
      hash: saved.hash,
      content: { ...saved.content, color: "red" },
    });
    expect((await api.get({ productId: ids[0] })).makerReference).toBeNull();
    expect(await snapshot()).toEqual(before);
    expect(provider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
