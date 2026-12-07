import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("mobile inventory source", () => {
  it("shares accessible stock filters and domain actions on desktop and mobile", async () => {
    const source = await readSource("src/app/(app)/inventory/page.tsx");

    expect(source).toContain("<ListToolbar");
    expect(source).toContain('id="inventory-stock"');
    expect(source).toMatch(/const inventoryStockFilterSchema = z\.enum\(\[\s*"all",\s*"lowStock",\s*"outOfStock",\s*"negativeStock",\s*"notInAssortment",?\s*\]\)/);
    expect(source).toContain('stockFilter: "all"');
    expect(source).toContain("data-inventory-page-summary");
    expect(source).toContain('href="/inventory/receiving"');
    expect(source).toContain('href="/inventory/counts"');
    expect(source).toContain(
      'return query ? `/inventory/transfers?${query}` : "/inventory/transfers"',
    );
    expect(source).toContain(
      'return query ? `/inventory/write-offs?${query}` : "/inventory/write-offs"',
    );
    expect(source).toContain("router.push(buildTransferHref())");
    expect(source).toContain("router.push(buildWriteOffHref())");
    expect(source).toContain('onSelect={() => openActionDialog("minStock")}');
  });

  it("keeps mobile inventory operations on manager backend procedures", async () => {
    const routerSource = await readSource("src/server/trpc/routers/inventory.ts");

    expect(routerSource).toMatch(/const inventoryStockFilterSchema = z\.enum\(\[\s*"all",\s*"lowStock",\s*"outOfStock",\s*"negativeStock",\s*"notInAssortment",?\s*\]\)/);
    expect(routerSource).toContain("normalizeInventorySearchTokens");
    expect(routerSource).toContain("buildInventoryProductSearchWhere");
    expect(routerSource).toContain("AND: searchTokens.map");
    expect(routerSource).toContain("buildLowStockSnapshotSql");
    expect(routerSource).toContain("postStockReceiving: managerProcedure");
    expect(routerSource).toContain("postStockWriteOff: managerProcedure");
    expect(routerSource).toContain("transfer: managerProcedure");
    expect(routerSource).toContain("adjust: managerProcedure");
    expect(routerSource).toContain("assertUserCanAccessStore");
  });

  it("keeps the saved assortment filter in the first stock request and defers its option labels", async () => {
    const source = await readSource("src/app/(app)/inventory/page.tsx");
    const listStart = source.indexOf("const inventoryScope = useMemo");
    const optionsStart = source.indexOf("const catalogSettingsQuery =");
    const listSetup = source.slice(listStart, optionsStart);
    const optionsSetup = source.slice(optionsStart, source.indexOf("const adjustProductSearchQuery"));

    expect(listSetup).toContain("assortmentSourceKey: assortmentSourceKey || undefined");
    expect(listSetup).toContain("trpc.inventory.list.useQuery(inventoryListInput");
    expect(optionsSetup).toContain("inventoryQuery.isFetched");
    expect(optionsSetup).toContain("canFilterAssortment &&");
    expect(optionsSetup).toContain("catalogSettings.getData(catalogSettingsInput)");
  });

  it("uses mobile cards and bottom-sheet operations for inventory and sticky mobile receiving summary", async () => {
    const inventorySource = await readSource("src/app/(app)/inventory/page.tsx");
    const receivingSource = await readSource("src/components/inventory/receiving-workflow.tsx");

    expect(inventorySource).toContain("renderMobile={(item) =>");
    expect(inventorySource).toContain('variant: "success" as const');
    expect(inventorySource).toContain("mobileSheet");
    expect(receivingSource).toContain('className="overflow-x-hidden pb-[15rem] md:pb-0"');
    expect(receivingSource).toContain(
      'className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"',
    );
    expect(receivingSource).toContain(
      "md:grid-cols-[minmax(0,1fr)_5rem_5.5rem_5.25rem_4.5rem_2rem]",
    );
    expect(receivingSource).toContain("data-receiving-line-row");
    expect(receivingSource).toContain("lines.map((line, index) =>");
    expect(receivingSource).toContain("const lineNumber = index + 1");
    expect(receivingSource).toContain("{lineNumber}");
    expect(receivingSource).not.toContain("lg:flex-1 lg:overflow-y-auto");
    expect(receivingSource).toContain("handleReceivingInputKeyDown");
    expect(receivingSource).toContain("focusReceivingInputElement(nextInput, true)");
    expect(receivingSource).toContain(
      "focusReceivingInput(nextLine.key, field, viewport, { selectContents: true })",
    );
    expect(receivingSource).toContain("bazaar-doc-mobile-actions");
    expect(receivingSource).toContain("bottom-[calc(4.25rem+env(safe-area-inset-bottom))]");
    expect(receivingSource).toContain("receivingProductsCountShort");
    expect(receivingSource).toContain("receivingTotalQuantityShort");
    expect(receivingSource).toContain("pb-[env(safe-area-inset-bottom)]");
  });

  it("allows transfers to assign products to the destination store", async () => {
    const transferSource = await readSource("src/components/inventory/transfer-workflow.tsx");
    const inventoryServiceSource = await readSource("src/server/services/inventory.ts");

    expect(transferSource).toContain("destinationStock = destination?.snapshot.onHand ?? 0");
    expect(transferSource).not.toContain('description: t("transferProductUnavailableDestination")');
    expect(inventoryServiceSource).toContain("storeId: input.fromStoreId");
    expect(inventoryServiceSource).not.toMatch(/storeId:\s*input\.toStoreId,\s*isActive:\s*true/);
  });
});
