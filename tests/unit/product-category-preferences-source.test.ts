import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("store category preferences source", () => {
  it("stores category visibility per store without changing product assignments", async () => {
    const schema = await readSource("prisma/schema.prisma");
    const service = await readSource("src/server/services/productCategories.ts");

    expect(schema).toContain("model StoreCategoryPreference");
    expect(schema).toContain("@@unique([storeId, normalizedName])");
    expect(schema).toContain("categoryPreferences         StoreCategoryPreference[]");
    expect(service).toContain("listStoreProductCategoriesFromDb");
    expect(service).toContain("storeProducts:");
    expect(service).toContain("updateStoreProductCategoryPreference");
    expect(service).toContain("storeCategoryPreference.upsert");
    expect(service).not.toContain("data: { category: null");
  });

  it("enforces store access and owner/admin mutation scope", async () => {
    const router = await readSource("src/server/trpc/routers/productCategories.ts");

    expect(router).toContain("listForStore");
    expect(router).toContain("storeId: z.string().min(1).optional()");
    expect(router).toContain("setStoreVisibility: adminOrOrgOwnerProcedure");
    expect(router).toContain("assertUserCanAccessStore(ctx.prisma, ctx.user, input.storeId)");
  });

  it("reports category delete blockers without counting archived products as active usage", async () => {
    const page = await readSource("src/app/(app)/products/products-workspace.tsx");
    const service = await readSource("src/server/services/productCategories.ts");

    expect(service).toContain("categoryInUseDetails:");
    expect(service).toContain("isDeleted: false");
    expect(service).toContain("archivedProductUsageCount");
    expect(service).toContain("templateUsageCount");
    expect(service).toContain("storeCategoryPreference.deleteMany");
    expect(page).toContain("parseCategoryRemovalUsageDetails");
    expect(page).toContain("categoryRemoveBlockedOtherStoreProducts");
    expect(page).toContain("removeCategoryMutation.mutate({ name: categoryToRemove, storeId:");
  });

  it("creates newly managed categories inside the selected store scope", async () => {
    const page = await readSource("src/app/(app)/products/products-workspace.tsx");
    const service = await readSource("src/server/services/productCategories.ts");

    expect(page).toContain("createCategoryMutation.mutate({ name: trimmed, storeId:");
    expect(page).toContain("trpcUtils.productCategories.listForStore.invalidate()");
    expect(service).toContain("STORE_CATEGORY_PREFERENCE_UPDATE");
    expect(service).toContain("isVisibleInForms: true");
    expect(service).toContain("isArchived: false");
  });

  it("filters product-form suggestions while preserving hidden assigned categories", async () => {
    const source = await readSource("src/components/product-form.tsx");

    expect(source).toContain("trpc.productCategories.listForStore.useQuery");
    expect(source).toContain("categoryStoreId");
    expect(source).toContain("categoryHiddenBadge");
    expect(source).toContain("categoryShowHidden");
    expect(source).toContain("categoryMetaByKey");
    expect(source).not.toContain("legacyCategoryOptionsQuery");
    expect(source).not.toContain("trpc.productCategories.list.useQuery");
  });

  it("adds a category management route", async () => {
    const page = await readSource("src/app/(app)/settings/categories/page.tsx");

    expect(page).toContain('useTranslations("categorySettings")');
    expect(page).toContain("productCategories.listForStore.useQuery");
    expect(page).toContain("productCategories.setStoreVisibility.useMutation");
    expect(page).toContain("isVisibleInForms: false");
    expect(page).toContain("isArchived: true");
  });
});
