import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createContractTerms } from "@/server/billing/contractTerms";
import {
  getSubscriptionUsage,
  reserveSubscriptionUsage,
  settleSubscriptionUsage,
} from "@/server/billing/subscriptionUsage";
import { withAiPrivacyIdentity } from "@/server/services/aiPrivacy";
import { createDrafts, fillDraft } from "@/server/services/mMarketDrafts";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";
import type * as AiProvider from "@/server/services/aiProvider";
import type * as ProductAiImages from "@/server/services/productAiImages";
import { AI_PRIVACY_CONSENT_VERSION } from "@/lib/aiPrivacy";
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
const prepare = async (input?: { products?: number; rulesOnly?: boolean }) => {
  const f = await seedBase({ plan: "ENTERPRISE" });
  await prisma.user.updateMany({
    where: { organizationId: f.org.id, id: { not: f.adminUser.id } },
    data: { isActive: false },
  });
  await prisma.organization.update({
    where: { id: f.org.id },
    data: { currentPeriodEndsAt: new Date(Date.now() + 30 * 86400000) },
  });
  await prisma.subscriptionContract.create({
    data: {
      organizationId: f.org.id,
      catalogVersion: "2026-11",
      termsSnapshot: createContractTerms("2026-11"),
    },
  });
  await prisma.mMarketIntegration.create({ data: { orgId: f.org.id } });
  await prisma.mMarketBranchMapping.create({
    data: { orgId: f.org.id, storeId: f.store.id, mmarketBranchId: "synthetic-branch" },
  });
  const fields = input?.rulesOnly
    ? [
        { key: "manufacturer", label: "Производитель" },
        { key: "model", label: "Модель" },
      ]
    : [
        { key: "color", label: "Цвет" },
        { key: "type", label: "Тип" },
      ];
  for (const [index, field] of fields.entries()) {
    await prisma.attributeDefinition.create({
      data: {
        organizationId: f.org.id,
        key: field.key,
        labelRu: field.label,
        labelKg: field.label,
        type: "TEXT",
        required: true,
      },
    });
    await prisma.categoryAttributeTemplate.create({
      data: {
        organizationId: f.org.id,
        category: "Test Category",
        attributeKey: field.key,
        order: index,
      },
    });
  }
  const products = [f.product];
  for (let index = 1; index < (input?.products ?? 1); index++) {
    const product = await prisma.product.create({
      data: {
        organizationId: f.org.id,
        supplierId: f.supplier.id,
        sku: `AI-TEST-${index}`,
        name: `Test item ${index}`,
        unit: f.baseUnit.code,
        baseUnitId: f.baseUnit.id,
      },
    });
    await prisma.storeProduct.create({
      data: { organizationId: f.org.id, storeId: f.store.id, productId: product.id },
    });
    products.push(product);
  }
  for (const product of products) {
    await prisma.product.update({
      where: { id: product.id },
      data: {
        name: "Отвёртка A-16",
        category: "Test Category",
        photoUrl: input?.rulesOnly ? null : "https://example.invalid/synthetic.jpg",
      },
    });
    await prisma.inventorySnapshot.create({
      data: {
        storeId: f.store.id,
        productId: product.id,
        variantKey: "BASE",
        onHand: 1,
        onOrder: 0,
        allowNegativeStock: false,
      },
    });
  }
  await prisma.user.update({
    where: { id: f.adminUser.id },
    data: { aiConsentVersion: AI_PRIVACY_CONSENT_VERSION, aiConsentGrantedAt: new Date() },
  });
  const scope = { organizationId: f.org.id, userId: f.adminUser.id, storeIds: null };
  await createDrafts(
    scope,
    products.map((p) => p.id),
  );
  return { ...f, scope };
};
const autofill = (f: Awaited<ReturnType<typeof prepare>>) =>
  withAiPrivacyIdentity(f.scope, () =>
    fillDraft(f.scope, { productId: f.product.id, revision: 1 }),
  );
(shouldRunDbTests ? describe : describe.skip)("MMarket per-card AI subscription quota", () => {
  beforeEach(async () => {
    await resetDatabase();
    provider.mockReset();
  });

  it("charges one AI operation for one saved card even when it fills two fields", async () => {
    const f = await prepare();
    provider.mockResolvedValueOnce(responseFor({ ...suggestion, ...evidence }));
    await autofill(f);
    expect(await prisma.mMarketDraft.findFirst()).toMatchObject({
      type: suggestion.type,
      color: suggestion.color,
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(await prisma.variantAttributeValue.count()).toBe(0);
    expect(
      (await getSubscriptionUsage(f.org.id)).find((row) => row.resource === "ai"),
    ).toMatchObject({ used: 1, reserved: 0 });
  });

  it("rejects a draft when the AI quota runs out before provider work", async () => {
    const f = await prepare({ products: 2 });
    const lease = await reserveSubscriptionUsage({
      organizationId: f.org.id,
      resource: "ai",
      operationKey: randomUUID(),
      units: 500,
    });
    await settleSubscriptionUsage(lease, true);
    await expect(autofill(f)).rejects.toThrow("billingUsageLimitReached");
    expect(provider).not.toHaveBeenCalled();
    expect(await prisma.variantAttributeValue.count()).toBe(0);
    expect(
      (await getSubscriptionUsage(f.org.id)).find((row) => row.resource === "ai"),
    ).toMatchObject({ used: 500, reserved: 0 });
  });

  it("releases the client allowance when AI fails to supply a saved result", async () => {
    const f = await prepare();
    provider.mockRejectedValue(new Error("aiRequestFailed"));
    await expect(autofill(f)).rejects.toThrow();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(
      (await getSubscriptionUsage(f.org.id)).find((row) => row.resource === "ai"),
    ).toMatchObject({ used: 0, reserved: 0 });
    expect(await prisma.subscriptionUsageReservation.count({ where: { state: "RESERVED" } })).toBe(
      0,
    );
  });

  it("does not charge or call AI for creating draft listings", async () => {
    await prepare({ rulesOnly: true });
    expect(await prisma.mMarketDraft.count()).toBe(1);
    expect(provider).not.toHaveBeenCalled();
    expect(await prisma.subscriptionUsageReservation.count()).toBe(0);
  });
});
