import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("index page source layout", () => {
  it.each([
    [
      "products",
      "src/app/(app)/products/products-workspace.tsx",
      '<CardTitle className="tracking-tight">{t("title")}</CardTitle>',
    ],
    [
      "inventory",
      "src/app/(app)/inventory/page.tsx",
      '<CardTitle>{t("inventoryOverview")}</CardTitle>',
    ],
  ])(
    "keeps saved views, columns and table/grid controls in one desktop row on %s",
    async (_pageName, relativePath, marker) => {
      const source = await readSource(relativePath);
      const tableHeaderStart = source.indexOf(marker);
      expect(tableHeaderStart).toBeGreaterThanOrEqual(0);
      const tableHeaderSource = source.slice(
        tableHeaderStart,
        source.indexOf("</CardHeader>", tableHeaderStart),
      );

      expect(tableHeaderSource).toContain("lg:flex-row");
      expect(tableHeaderSource).toContain("lg:flex-wrap");
      expect(tableHeaderSource).toContain("lg:items-center");
      expect(tableHeaderSource).toContain("shrink-0");
      expect(tableHeaderSource).not.toContain("sm:items-end");
    },
  );

  it("sends bulk on-hand as one durable atomic operation", async () => {
    const source = await readSource("src/app/(app)/inventory/page.tsx");
    const serviceSource = await readSource("src/server/services/inventory.ts");
    const handlerStart = source.indexOf("const handleBulkOnHandSubmit");
    const handlerSource = source.slice(handlerStart, handlerStart + 2200);

    expect(source).not.toContain("BULK_ON_HAND_CHUNK_SIZE");
    expect(handlerSource).toContain("[...selectedSnapshotIds].sort()");
    expect(handlerSource).toContain("bulkOnHandOperationRef");
    expect(handlerSource).toContain("bulkOnHandMutation.mutateAsync");
    expect(handlerSource).toContain("setBulkOnHandProgress");
    expect(serviceSource).not.toContain("BULK_SET_ON_HAND_TRANSACTION_CHUNK_SIZE");
    expect(serviceSource).toContain("key: input.idempotencyKey");
    expect(serviceSource).toContain("snapshots.length !== snapshotIds.length");
    expect(serviceSource).toContain("{ maxWait: 10_000, timeout: 120_000 }");
  });

  it("sends selected export columns to the server instead of slicing CSV indexes locally", async () => {
    const pageSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const schemaSource = await readSource("src/server/trpc/routers/products.schemas.ts");
    const serviceSource = await readSource("src/server/services/products/read.ts");

    expect(schemaSource).toContain("productExportColumnKeyEnum");
    expect(schemaSource).toContain("columns:");
    expect(pageSource).toMatch(/columns: selected(?:Export)?Columns/);
    expect(pageSource).toContain("/api/products/export");
    expect(pageSource).not.toContain("const indexes = productExportColumnKeys");
    expect(serviceSource).toContain("selectedColumns.map((column) => column.header)");
    expect(serviceSource).toContain("selectedColumns.map((column) => column.key)");
  });

  it("exposes filtered AI description generation without requiring selected rows", async () => {
    const pageSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const pageHeaderStart = pageSource.indexOf("<PageHeader");
    const tableCardStart = pageSource.indexOf(
      '<CardTitle className="tracking-tight">{t("title")}</CardTitle>',
    );
    const contentStart = pageSource.indexOf("<CardContent", tableCardStart);
    const selectionToolbarStart = pageSource.indexOf("<SelectionToolbar", contentStart);
    const filteredActionStart = pageSource.indexOf(
      "handleBulkGenerateDescriptionsForCurrentFilter",
      pageHeaderStart,
    );

    expect(pageSource).toContain("const handleBulkGenerateDescriptionsForCurrentFilter = async (");
    expect(pageSource).toContain("overwriteExisting: options.overwriteExisting ?? true");
    expect(pageSource).toMatch(/handleBulkGenerateDescriptionsForCurrentFilter\(\{\s*overwriteExisting: false,/);
    expect(pageHeaderStart).toBeGreaterThan(-1);
    expect(tableCardStart).toBeGreaterThan(-1);
    expect(filteredActionStart).toBeGreaterThan(pageHeaderStart);
    expect(filteredActionStart).toBeLessThan(tableCardStart);
    expect(selectionToolbarStart).toBeGreaterThan(contentStart);
  });

  it("keeps variant sale prices in the product form contract", async () => {
    const formSource = await readSource("src/components/product-form.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");
    const serviceSource = await readSource("src/server/services/products.ts");

    expect(formSource).toContain("storePriceKgs?: number");
    expect(formSource).toContain("name={`variants.${variant.index}.storePriceKgs`}");
    expect(formSource).toContain("storePriceKgs: submitMoneyToKgs");
    expect(detailSource).toContain("storeId: selectedSettingsStore?.storeId");
    expect(serviceSource).toContain("upsertStoreVariantPrices");
    expect(serviceSource).toContain("variantKey: variant.id");
  });

  it("uses manager-or-admin product management gates on product create and edit screens", async () => {
    const listSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const createSource = await readSource("src/app/(app)/products/new/page.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");

    expect(listSource).toContain(
      'const canManageProducts = role === "ADMIN" || role === "MANAGER";',
    );
    expect(listSource).toContain("const canSelectProducts = canManageProducts;");
    expect(listSource).toContain("if (!canManageProducts || arrangeCategoriesRunning)");
    expect(listSource).toContain(
      "if (!enableBarcode || !selectedList.length || !canManageProducts)",
    );
    expect(createSource).toContain(
      'const canManageProducts = session?.user?.role === "ADMIN" || session?.user?.role === "MANAGER";',
    );
    expect(createSource).toContain('status === "authenticated" && canManageProducts');
    expect(detailSource).toContain(
      'const canManageProducts = role === "ADMIN" || role === "MANAGER";',
    );
    expect(detailSource).toContain("const productActions = canManageProducts ? (");
    expect(detailSource).toMatch(/saveBar=\{\s*canManageProducts \? \(\s*<ProductEditorSaveBar/);
    expect(createSource).toContain(
      "const [productFormDirty, setProductFormDirty] = useState(false);",
    );
    expect(createSource).toContain('t("saveBarNewProduct")');
    expect(createSource).toContain('t("saveBarUnsavedProduct")');
    expect(createSource).toContain("onDirtyChange={setProductFormDirty}");
    expect(detailSource).toContain(
      "const productEditorDirty = productFormDirty;",
    );
    expect(detailSource).toContain('t("saveBarSaved")');
    expect(detailSource).toContain('t("saveBarUnsavedChanges")');
    expect(detailSource).toContain("onDirtyChange={setProductFormDirty}");
    expect(detailSource).toContain("savedRevision={productFormSavedRevision}");
    expect(detailSource).toContain("readOnly={!canManageProducts}");
  });

  it("defaults products to latest changes first and delegates permanent deletion to its reviewed dialog", async () => {
    const listSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const tableStateSource = await readSource("src/lib/products-table-state.ts");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");
    const readServiceSource = await readSource("src/server/services/products/read.ts");

    expect(tableStateSource).toContain("const productsDefaultSortVersion = 4;");
    expect(tableStateSource).toContain("migrateProductsTableState");
    expect(tableStateSource).toContain('key: "updatedAt"');
    expect(tableStateSource).toContain('direction: "desc"');
    expect(listSource).toContain("const createdAtResult =");
    expect(listSource).not.toContain("trpc.products.deletePermanent.useMutation");
    expect(listSource).toContain("ProductDeletionDialog");
    expect(detailSource).toContain("ProductDeletionDialog");
    expect(detailSource).not.toContain("trpc.products.deletePermanent.useMutation");
    expect(detailSource).not.toContain("confirmDeletePermanent");
    expect(readServiceSource).toContain('const sortKey = input?.sortKey ?? "updatedAt";');
    expect(readServiceSource).toContain('const sortDirection = input?.sortDirection ?? "desc";');
  });

  it("wires store-scoped product behavior settings through product screens", async () => {
    const listSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const createSource = await readSource("src/app/(app)/products/new/page.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");
    const formSource = await readSource("src/components/product-form.tsx");
    const storeRouterSource = await readSource("src/server/trpc/routers/stores.ts");
    const productServiceSource = await readSource("src/server/services/products.ts");
    const productReadSource = await readSource("src/server/services/products/read.ts");
    const productSchemasSource = await readSource("src/server/trpc/routers/products.schemas.ts");
    const productMutationsSource = await readSource("src/server/services/products/mutations.ts");
    const duplicateDialogSource = await readSource(
      "src/components/products/product-duplicate-dialog.tsx",
    );

    expect(storeRouterSource).toContain("updateProductSettings");
    expect(storeRouterSource).toContain("adminOrOrgOwnerProcedure");
    expect(createSource).toContain("enableSku={enableSku}");
    expect(createSource).toContain("enableBarcode={enableBarcode}");
    expect(createSource).toContain("trpcUtils.products.suggestSku.invalidate()");
    expect(listSource).toContain("const productSearchPlaceholder = useMemo");
    expect(listSource).toContain('return t("searchPlaceholderNameOnly");');
    expect(listSource).toContain("placeholder={productSearchPlaceholder}");
    expect(detailSource).toContain("enableSimilarProductCheck={enableSimilarProductCheck}");
    expect(detailSource).toContain("minStock: selectedSettingsStore?.minStock");
    expect(detailSource).toContain("selectedSettingsStore?.minStock");
    expect(detailSource).toContain("<StockQuantityCell");
    expect(detailSource).toContain("variantId={variant.variantId}");
    expect(detailSource).toContain("version={variant.stockVersion}");
    expect(listSource).toContain("<ProductDuplicateDialog");
    expect(detailSource).toContain("<ProductDuplicateDialog");
    expect(duplicateDialogSource).toContain("copyInventory");
    expect(duplicateDialogSource).toContain("copyVariants: true");
    expect(duplicateDialogSource).toContain("copyInventory: false");
    expect(duplicateDialogSource).toContain("setPendingNavigation(");
    expect(duplicateDialogSource).toContain("if (open || !pendingNavigation)");
    expect(duplicateDialogSource).toContain("window.requestAnimationFrame");
    expect(listSource).toContain('buildProductListLaunchedHref("/products/new"');
    expect(listSource).toContain('params.set("returnTo", productsListReturnPath)');
    expect(formSource).toContain("enableSimilarProductCheck &&");
    expect(formSource).toContain("{enableSku ? (");
    expect(formSource).toContain("{compactCreate && enableBarcode ? (");
    expect(formSource).toContain(
      "{!compactCreate && enableBarcode ? barcodeManagementSection : null}",
    );
    expect(formSource).toContain("!enableSku || !variant.sku?.trim()");
    expect(productServiceSource).toContain("copyImages ? source.photoUrl : null");
    expect(productServiceSource).toContain('referenceType: "PRODUCT_DUPLICATE"');
    expect(productServiceSource).toContain("copiedVariantIdBySourceId");
    expect(productServiceSource).toContain("omittedBarcodesCount");
    expect(productServiceSource).toContain("minStock?: number | null");
    expect(productServiceSource).toContain("minStock: input.minStock");
    expect(productServiceSource).toContain("source.reorderPolicies.filter");
    expect(productReadSource).toContain("prisma.reorderPolicy.findMany");
    expect(productReadSource).toContain("minStock: minStockByStore.get(store.id) ?? 0");
    expect(productSchemasSource).toContain("minStock: z.number().multipleOf(0.001).min(0).optional()");
    expect(productMutationsSource).toContain("minStock: input.minStock");
  });

  it("separates quick and selective duplication and returns saved products to the list", async () => {
    const listSource = await readSource("src/app/(app)/products/products-workspace.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");
    const createSource = await readSource("src/app/(app)/products/new/page.tsx");
    const dialogSource = await readSource("src/components/products/product-duplicate-dialog.tsx");
    const serviceSource = await readSource("src/server/services/products.ts");

    const listQuickAction = listSource.indexOf('key: "duplicate"');
    const listSelectiveAction = listSource.indexOf('key: "selective-duplicate"');
    const detailQuickAction = detailSource.indexOf('{t("duplicate")}');
    const detailSelectiveAction = detailSource.indexOf('{t("selectiveDuplicate")}');

    expect(listQuickAction).toBeGreaterThan(-1);
    expect(listSelectiveAction).toBeGreaterThan(listQuickAction);
    expect(listSource.slice(listQuickAction, listSelectiveAction)).toContain(
      "duplicateProduct(product.id, storeId)",
    );
    expect(listSource.slice(listQuickAction, listSelectiveAction)).toContain("if (!storeId)");
    expect(listSource.slice(listQuickAction, listSelectiveAction)).toContain("setDuplicateTarget");
    expect(listSource.slice(listSelectiveAction, listSelectiveAction + 400)).toContain(
      "setDuplicateTarget",
    );
    expect(detailQuickAction).toBeGreaterThan(-1);
    expect(detailSelectiveAction).toBeGreaterThan(detailQuickAction);
    expect(detailSource).toContain(
      "quickDuplicate.duplicateProduct(productId, storeId)",
    );
    expect(detailSource).toContain(
      "const storeId = returnStoreId || selectedSettingsStore?.storeId;",
    );
    expect(detailSource).toContain(
      "actionAfterMenuCloseRef.current = () => setDuplicateDialogOpen(true)",
    );
    expect(dialogSource).toContain("setName(productName)");
    expect(dialogSource).not.toContain('setName(t("duplicateNameTemplate"');
    expect(serviceSource).toContain("const duplicateName = input.name?.trim() || source.name;");
    expect(serviceSource).not.toContain("`${source.name} (Copy)`");
    expect(createSource).toContain('router.push("/products");');
    expect(detailSource).toContain("router.push(productEditReturnPath);");
  });

  it("updates archive state immediately and reconciles all product readers", async () => {
    const source = await readSource("src/app/(app)/products/products-workspace.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");

    expect(source).toContain("const patchProductArchiveState = useCallback");
    expect(source).toContain("items: current.list.items.filter((item) => item.id !== productId)");
    expect(source).toContain("onMutate: async ({ productId }) =>");
    expect(source).toContain("productsBootstrapUtils.cancel(productsBootstrapInput)");
    expect(source).toContain("productsBootstrapUtils.invalidate(productsBootstrapInput)");
    expect(source).toContain("trpcUtils.inventory.searchProducts.invalidate()");
    expect(detailSource).toContain("onSuccess: async () =>");
    expect(detailSource).toContain("trpcUtils.products.bootstrap.invalidate()");
    expect(detailSource).toContain('router.push("/products")');
  });

  it("exposes store-scoped product behavior settings on the profile page", async () => {
    const profileSource = await readSource("src/app/(app)/settings/profile/page.tsx");
    const orgSettingsSource = await readSource("src/server/services/orgSettings.ts");
    const storeRouterSource = await readSource("src/server/trpc/routers/stores.ts");
    const providersSource = await readSource("src/app/providers.tsx");
    const signOutSource = await readSource("src/components/signout-button.tsx");

    expect(profileSource).toContain('t("productSettings.title")');
    expect(profileSource).not.toContain('prefix: "products-table-state"');
    expect(profileSource).not.toContain("productSettingsStoreReady");
    expect(profileSource).toContain(
      "businessQuery.data?.organization.id === session?.user?.organizationId",
    );
    expect(profileSource).toContain("productSettingsLoading ? (");
    expect(profileSource).toContain('name="storeId"');
    expect(profileSource).toContain("handleStoreChange(value)");
    expect(profileSource).toContain('name="enableSku"');
    expect(profileSource).toContain('name="enableBarcode"');
    expect(profileSource).toContain('name="enableSimilarProductCheck"');
    expect(profileSource).toContain('t("productSettings.storeHint")');
    expect(profileSource).toContain("trpc.stores.updateProductSettings.useMutation");
    expect(profileSource).toContain("businessData.selectedStore.enableSku ?? true");
    expect(profileSource).toContain("trpcUtils.products.bootstrap.invalidate()");
    expect(profileSource).toContain("trpcUtils.products.storePricing.invalidate()");
    expect(providersSource).toContain("QuerySessionIsolationBoundary");
    expect(providersSource).toContain("queryClient.clear()");
    expect(signOutSource).toContain("queryClient.clear()");
    expect(orgSettingsSource).toContain("enableSku: true");
    expect(orgSettingsSource).toContain("enableBarcode: true");
    expect(orgSettingsSource).toContain("enableSimilarProductCheck: true");
    expect(orgSettingsSource).toContain("requestedStoreId && !requestedStore");
    expect(storeRouterSource).toContain("updateProductSettings: adminOrOrgOwnerProcedure");
  });

  it("keeps shared mobile list pagination touch-friendly", async () => {
    const responsiveListSource = await readSource("src/components/responsive-data-list.tsx");
    const buttonSource = await readSource("src/components/ui/button.tsx");
    const selectSource = await readSource("src/components/ui/select.tsx");
    const globalsSource = await readSource("src/app/globals.css");

    expect(responsiveListSource).toContain('size="icon"');
    expect(buttonSource).toContain("h-[var(--control-height)] w-[var(--control-height)]");
    expect(selectSource).toContain("h-[var(--control-height)]");
    expect(globalsSource).toContain("--control-height: 2.5rem;");
  });

  it("does not show barcode UI on product edit before store settings are loaded", async () => {
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");

    expect(detailSource).toContain("const productSettingsLoaded = storePricingQuery.isSuccess;");
    expect(detailSource).toContain("const enableBarcode = productSettingsLoaded");
    expect(detailSource).toContain("? (selectedSettingsStore?.enableBarcode ?? true)");
    expect(detailSource).toContain("storePricingQuery.isLoading ||");
    expect(detailSource).toContain("if (!productQuery.data || !formValues)");
  });
});
