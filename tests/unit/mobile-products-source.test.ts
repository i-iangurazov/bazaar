import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("mobile products source", () => {
  it("shares product filters while retaining mobile product cards and same-tab actions", async () => {
    const source = await readSource("src/app/(app)/products/products-workspace.tsx");

    expect(source).toContain("<ListToolbar");
    expect(source).toContain('id="products-category"');
    const mobile = source.slice(source.indexOf("renderMobile={(product) =>"));
    expect(source).toContain('mobileItemsClassName="grid grid-cols-1 gap-2"');
    expect(mobile).toContain("relative size-12");
    expect(mobile).toContain('t("selectProduct", { name: product.name })');
    expect(mobile).toContain('<details className="group">');
    expect(source).toContain('action.key === "edit" ? { ...action, openInNewTab: false } : action');
    expect(source).toContain('<SelectItem value="missingImage">');
    expect(source).toContain('<SelectItem value="outOfStock">');
    expect(source).toContain("enableBarcode ? (");
  });

  it("keeps the extracted duplicate dialog mobile-safe", async () => {
    const duplicateDialogSource = await readSource(
      "src/components/products/product-duplicate-dialog.tsx",
    );

    expect(duplicateDialogSource).toContain("mobileSheet");
  });

  it("closes product action layers before quick or selective duplication navigates", async () => {
    const rowActionsSource = await readSource("src/components/row-actions.tsx");
    const detailSource = await readSource("src/app/(app)/products/[id]/page.tsx");
    const duplicateDialogSource = await readSource(
      "src/components/products/product-duplicate-dialog.tsx",
    );

    expect(rowActionsSource).toContain("pendingActionRef.current = action");
    expect(rowActionsSource).toContain("queueMicrotask(action)");
    expect(detailSource).toContain("actionAfterMenuCloseRef");
    expect(detailSource).toContain("queueMicrotask(action)");
    expect(duplicateDialogSource).toContain("if (open || !pendingNavigation)");
    expect(duplicateDialogSource).toContain("window.requestAnimationFrame");
  });

  it("offers the same image and stock readiness filters on desktop", async () => {
    const source = await readSource("src/app/(app)/products/products-workspace.tsx");
    const toolbarStart = source.indexOf("<ListToolbar");
    const toolbar = source.slice(toolbarStart, source.indexOf("</ListToolbar>", toolbarStart));
    expect(toolbarStart).toBeGreaterThan(-1);
    expect(toolbar).toContain('<SelectItem value="missingImage">');
    expect(toolbar).toContain('<SelectItem value="outOfStock">');
    expect(toolbar).toContain('<SelectItem value="negativeStock">');
    expect(toolbar).toContain('id="products-readiness"');
  });

  it("keeps mobile product form sectioned with an in-flow mobile save action", async () => {
    const source = await readSource("src/components/product-form.tsx");

    expect(source).toContain("data-mobile-product-form-sections");
    expect(source).toContain("mobileProductSectionClassName");
    expect(source).toContain('className="space-y-6 pb-28 md:pb-0"');
    expect(source).toContain('<FormActions className="hidden md:flex">');
    expect(source).toContain("scrollbar-none -mx-1 flex gap-2 overflow-x-auto");
    expect(source).toContain(
      'className="mt-4 rounded-md border border-border bg-background p-3 shadow-[0_10px_30px_rgba(15,23,42,0.08)] md:hidden"',
    );
    expect(source).toContain('enableSku ? [t("sku")] : []');
    expect(source).toContain('enableBarcode ? [t("barcodes")] : []');
  });

  it("keeps quick-create cost in the core fields after minimum stock", async () => {
    const source = await readSource("src/components/product-form.tsx");

    const minStockIndex = source.indexOf('name="minStock"');
    const quickCostIndex = source.indexOf('name="avgCostKgs"', minStockIndex);
    const barcodeIndex = source.indexOf("{compactCreate && enableBarcode", quickCostIndex);

    expect(minStockIndex).toBeGreaterThan(-1);
    expect(quickCostIndex).toBeGreaterThan(minStockIndex);
    expect(barcodeIndex).toBeGreaterThan(quickCostIndex);
    expect(source).toContain('FormLabel>{t("quickAvgCost")}</FormLabel>');
    expect(source).not.toContain('title={t("profitabilityTitle")}');
  });
});
