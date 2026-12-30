import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, type BrowserContext, type Page, type Locator } from "playwright";
import { verifyProductTable, waitForReadyProductList } from "./product-table-check";
import { verifyProductEditor } from "./product-editor-check";
import { verifyPosPaymentChoices } from "./pos-payment-check";
import { verifyPosCatalogImages, verifyPosCheckoutLayout } from "./pos-checkout-layout-check";
import { verifyPosReceiptEditing } from "./pos-receipt-edit-check";
import { verifyFractionalQuantities } from "./fractional-quantity-check";
import { verifySearchInputs } from "./search-input-check";
import { verifyPosSearchSelection } from "./pos-search-selection-check";
import { verifyProductBarcodeTransfer } from "./product-barcode-transfer-check";
import { verifyProductUnitChange } from "./product-unit-change-check";
import { verifyProductCameraSearch } from "./product-camera-search-check";
import { verifyInventoryMinStock } from "./inventory-min-stock-check";
import { verifyImportConnections } from "./import-connect-check";
import { verifyReceivingSelection } from "./receiving-selection-check";
import { verifyStoreVisibilityAndTransfer } from "./store-visibility-transfer-check";
import { verifyPosPhotoAndWholesale } from "./pos-photo-wholesale-check";
import { verifyStockCountSearch } from "./stock-count-search-check";
import { dashboardFixtureExpectation } from "./dashboard-fixture";
import { dashboardKpisAreReady, dashboardKpiValueSelector, listWorkspaceIsReady } from "./workspace-readiness";
import { openMobileBaam, returnFromMobileBaam } from "../baam/mobile-workspace-check";
const base = process.env.UX_HTTPS === "1" ? "https://localhost:3122" : "http://localhost:3122";
const f = JSON.parse(await readFile("artifacts/ux/fixture.json", "utf8"));
const directory = "artifacts/ux/flows";
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: process.env.UI_BROWSER_CHANNEL });
const checks: string[] = [];
const errors: string[] = [];
const record = (name: string) => {
  checks.push(name);
  console.log(`PASS ${name}`);
};
async function until(check: () => Promise<boolean>, message: string, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
async function api(context: BrowserContext, name: string, input: unknown, mutation = false) {
  const response = mutation
    ? await context.request.post(`${base}/api/trpc/${name}`, { data: { json: input } })
    : await context.request.get(
        `${base}/api/trpc/${name}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`,
      );
  const result = await response.json();
  if (result.error) throw new Error(JSON.stringify(result.error));
  return result.result.data.json;
}
async function login(role: string, touch = false, userAgent?: string) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    hasTouch: touch,
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
    ...(userAgent ? { userAgent } : {}),
  });
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ru", url: base }]);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
  );
  const { csrfToken } = await (await context.request.get(base + "/api/auth/csrf")).json();
  await context.request.post(base + "/api/auth/callback/credentials", {
    form: {
      csrfToken,
      email: `${role}@test.local`,
      password: "BazaarUxTest123!",
      json: "true",
      callbackUrl: base,
    },
  });
  const session = await (await context.request.get(base + "/api/auth/session")).json();
  assert.equal(
    session.user?.role,
    role.toUpperCase(),
    "Browser checks require a real authenticated session",
  );
  return context;
}
async function open(context: BrowserContext, path: string) {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", async (response) => {
    if (response.url().includes("inventory.setOnHand") && !response.ok())
      console.log("Inventory rejection", response.status());
  });
  await page.goto(base + path, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.locator("main").first().waitFor();
  return page;
}
async function readyList(page: Page) {
  await waitForReadyProductList(page);
}
async function searchProducts(page: Page, value: string) {
  await readyList(page);
  await page.locator("#products-search").fill(value);
  // Typing updates a local draft first. Wait for the committed URL and list,
  // rather than reloading while the intentional debounce is still pending.
  await page.waitForURL((url) => url.searchParams.get("q") === value);
  await readyList(page);
}
async function clearOfBaam(page: Page, action: Locator) {
  await until(async () => {
    const button = await action.boundingBox();
    const launcher = await page.locator("[data-baam-launcher]").boundingBox();
    return Boolean(
      button &&
      launcher &&
      (button.x + button.width <= launcher.x ||
        launcher.x + launcher.width <= button.x ||
        button.y + button.height <= launcher.y ||
        launcher.y + launcher.height <= button.y),
    );
  }, "BAAM covered an essential action");
}
async function stock(context: BrowserContext) {
  const data = await api(context, "inventory.list", {
    storeId: f.storeId,
    search: f.products[0].sku,
  });
  return data.items.find(
    (item: { snapshot: { productId: string; variantId: string | null } }) =>
      item.snapshot.productId === f.productId && !item.snapshot.variantId,
  ).snapshot;
}
const stockCell = (page: Page) =>
  page.locator(`[data-inline-cell="products:${f.storeId}:${f.productId}:onHand"]:visible`);
const stockEditor = (page: Page) =>
  page.getByRole("textbox", { name: "Редактирование поля: В наличии", exact: true });
async function editStock(page: Page, amount: string) {
  await stockCell(page).dblclick();
  await stockEditor(page).fill(amount);
}
async function commitStock(page: Page) {
  await stockEditor(page).press("Enter");
  await stockEditor(page).waitFor({ state: "hidden" });
}
let failure: string | undefined;
try {
  const admin = await login("admin");
  const tablePage = await admin.newPage();
  await verifyProductTable(tablePage, base, f.storeId, `${directory}/product-table`);
  await tablePage.close();
  record(
    "Product card has one contour; table scroll, row menus and pagination work at four widths",
  );
  for (const path of ["/stores", "/suppliers"]) {
    const formPage = await admin.newPage();
    let releaseSession!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    await formPage.route("**/api/auth/session", async (route) => {
      await gate;
      await route.continue();
    });
    await formPage.goto(`${base}${path}?create=1`);
    await formPage.locator("[data-baam-launcher]").waitFor();
    assert.equal(
      new URL(formPage.url()).searchParams.get("create"),
      "1",
      "Creation shortcut was consumed before the user's role resolved",
    );
    assert.equal(await formPage.getByRole("dialog").count(), 0);
    releaseSession();
    const dialog = formPage.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(
      await dialog.evaluate((element) => element.contains(document.activeElement)),
      true,
    );
    await formPage.screenshot({ path: `${directory}/${path.slice(1)}-create-shortcut.png` });
    await formPage.unroute("**/api/auth/session");
    await formPage.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await formPage.close();
  }
  record("Store and supplier creation shortcuts wait for the session and open focused forms");
  const fixtureSale = await api(admin, "pos.sales.get", { saleId: f.saleId });
  assert.ok(fixtureSale, "The seeded POS sale must exist");
  assert.equal(fixtureSale.status, "COMPLETED");
  assert.equal(fixtureSale.totalKgs, 217);
  assert.equal(fixtureSale.storeId, f.storeId);
  assert.ok(fixtureSale.completedAt, "The seeded POS sale must have a completion time");
  let dashboardReadStartedAt = new Date();
  const dashboard = await open(admin, `/dashboard?storeId=${f.storeId}`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const expected = dashboardFixtureExpectation({
      completedAt: fixtureSale.completedAt,
      now: dashboardReadStartedAt,
      saleTotal: fixtureSale.totalKgs,
    });
    await dashboard.waitForFunction(dashboardKpisAreReady, undefined, { timeout: 90_000 });
    const business = await api(admin, "dashboard.bootstrap", {
      storeId: f.storeId,
      includeRecentActivity: false,
      includeRecentMovements: false,
    });
    await dashboard.waitForFunction(dashboardKpisAreReady, undefined, { timeout: 90_000 });
    const [kpiCount, salesValue, receiptsValue] = await Promise.all([
      dashboard.locator("[data-dashboard-kpi]").count(),
      dashboard.locator(dashboardKpiValueSelector("sales")).innerText(),
      dashboard.locator(dashboardKpiValueSelector("receipts")).innerText(),
    ]);
    const formatted = await dashboard.evaluate(
      ({ todaySales, todayReceipts }) => ({
        sales: new Intl.NumberFormat("ru-RU", {
          style: "currency",
          currency: "KGS",
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(todaySales),
        receipts: new Intl.NumberFormat("ru-RU").format(todayReceipts),
      }),
      expected,
    );
    const readFinished = dashboardFixtureExpectation({
      completedAt: fixtureSale.completedAt,
      now: new Date(),
      saleTotal: fixtureSale.totalKgs,
    });
    // Only a real Bishkek midnight during this read permits one fresh snapshot.
    if (expected.currentBusinessDate !== readFinished.currentBusinessDate) {
      assert.equal(attempt, 0, "The business date changed again during the dashboard retry");
      dashboardReadStartedAt = new Date();
      await dashboard.reload({ waitUntil: "domcontentloaded" });
      continue;
    }
    assert.equal(kpiCount, 4);
    assert.equal(business.summary.business.todaySalesKgs, expected.todaySales);
    assert.equal(business.summary.business.receiptsCount, expected.todayReceipts);
    const saleDay = business.summary.salesSeries.find(
      (day: { date: string }) => day.date === expected.saleBusinessDate,
    );
    assert.ok(saleDay, "The sales series must retain the seeded sale's business date");
    assert.equal(saleDay.salesKgs, 217);
    assert.equal(saleDay.receiptsCount, 1);
    const normalizeWhitespace = (value: string) => value.replace(/\s+/gu, " ").trim();
    assert.equal(normalizeWhitespace(salesValue), normalizeWhitespace(formatted.sales));
    assert.equal(normalizeWhitespace(receiptsValue), normalizeWhitespace(formatted.receipts));
    break;
  }
  const attention = dashboard
    .locator('a[href*="/products?"][href*="readiness=missingPrice"]')
    .first();
  await attention.click();
  await readyList(dashboard);
  assert.equal(new URL(dashboard.url()).searchParams.get("storeId"), f.storeId);
  assert.equal(new URL(dashboard.url()).searchParams.get("readiness"), "missingPrice");
  await until(
    async () => (await dashboard.locator("[data-filter-summary]").innerText()).includes("Нет цены"),
    "Deep link failed: " + dashboard.url(),
  );
  record("Dashboard uses actual daily totals and opens the matching store/filter");
  await dashboard.getByRole("button", { name: "Сбросить фильтры", exact: true }).first().click();
  await until(
    async () => new URL(dashboard.url()).searchParams.get("readiness") === "all",
    "Deep-linked filter could not be cleared",
  );
  await searchProducts(dashboard, f.products[0].sku);
  await stockCell(dashboard).waitFor();
  const canonical = new URL(dashboard.url()).search;
  // The live router must see the filter before a document reload. Otherwise
  // return links/router.refresh can restore an older search despite a correct URL.
  const liveEdit = dashboard
    .locator("tr")
    .filter({ has: stockCell(dashboard) })
    .getByRole("link", { name: "Редактировать", exact: true });
  await until(async () => {
    const href = new URL((await liveEdit.getAttribute("href"))!, base);
    return href.searchParams.get("returnTo") === `/products${canonical}`;
  }, "Router did not synchronize the live list filters");
  await dashboard.reload();
  await readyList(dashboard);
  await stockCell(dashboard).waitFor();
  assert.equal(await dashboard.locator("#products-search").inputValue(), f.products[0].sku);
  const row = dashboard.locator("tr").filter({ has: stockCell(dashboard) });
  const editLink = row.getByRole("link", { name: "Редактировать", exact: true });
  assert.notEqual(await editLink.getAttribute("target"), "_blank");
  await editLink.click();
  await dashboard.waitForURL(`**/products/${f.productId}*`);
  await dashboard.goBack();
  await readyList(dashboard);
  await stockCell(dashboard).waitFor();
  assert.equal(new URL(dashboard.url()).search, canonical);
  record("Search/store survive reload, same-tab edit and browser Back");
  await searchProducts(dashboard, "nothing-matches-ux-1974");
  await dashboard.getByText("По этим условиям ничего не найдено", { exact: true }).waitFor();
  await dashboard.screenshot({ path: `${directory}/filtered-empty.png` });
  assert.equal(
    await dashboard.locator('main a[href^="/products/new"]').count(),
    1,
    "Filtered empty state must offer reset instead of duplicate creation prompts",
  );
  await dashboard.getByRole("button", { name: "Сбросить фильтры", exact: true }).first().click();
  await readyList(dashboard);
  await dashboard.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await until(
    async () => new URL(dashboard.url()).searchParams.get("page") === "2",
    "Pagination did not update URL",
  );
  await dashboard.reload();
  await readyList(dashboard);
  assert.equal(new URL(dashboard.url()).searchParams.get("page"), "2");
  record("Filtered empty/reset and page restoration work");
  await dashboard.goto(`${base}/products?storeId=${f.storeId}&readiness=missingPrice&pageSize=1`);
  await readyList(dashboard);
  const matching = await api(admin, "products.listIds", {
    storeId: f.storeId,
    readiness: "missingPrice",
  });
  assert.ok(matching.length > 1 && matching.length < 144);
  await dashboard
    .getByRole("checkbox", { name: "Выбрать записи на этой странице", exact: true })
    .check();
  const selection = dashboard.locator('[data-component="selection-toolbar"]');
  assert.equal(await selection.getAttribute("data-count"), "1");
  await selection.getByRole("button", { name: /Выбрать все/ }).click();
  await until(
    async () => (await selection.getAttribute("data-count")) === String(matching.length),
    "All-result selection ignored readiness",
  );
  await searchProducts(dashboard, "nothing-matches-selection");
  await selection.waitFor({ state: "hidden" });
  await dashboard.goto(`${base}/products?storeId=${f.storeId}&readiness=missingPrice&pageSize=1`);
  await readyList(dashboard);
  let releaseSelection!: () => void;
  let selectionRequested = false;
  const selectionGate = new Promise<void>((resolve) => {
    releaseSelection = resolve;
  });
  await dashboard.route("**/api/trpc/products.listIds*", async (route) => {
    selectionRequested = true;
    await selectionGate;
    await route.continue();
  });
  await dashboard
    .getByRole("checkbox", { name: "Выбрать записи на этой странице", exact: true })
    .check();
  await selection.getByRole("button", { name: /Выбрать все/ }).click();
  await until(async () => selectionRequested, "Select-all request did not start");
  await searchProducts(dashboard, "nothing-matches-selection");
  releaseSelection();
  await dashboard.waitForTimeout(700);
  assert.equal(await selection.count(), 0, "Late selection response restored hidden records");
  await dashboard.unroute("**/api/trpc/products.listIds*");
  await dashboard.goto(`${base}/products?storeId=${f.storeId}`);
  await readyList(dashboard);
  record(
    "Bulk selection is limited to filtered results and late responses cannot select hidden records",
  );
  await searchProducts(dashboard, f.products[0].sku);
  await stockCell(dashboard).waitFor();
  const initial = await stock(admin);
  await stockCell(dashboard).focus();
  await stockCell(dashboard).press("Enter");
  await stockEditor(dashboard).fill("987");
  await stockEditor(dashboard).press("Escape");
  await until(
    async () => await stockCell(dashboard).evaluate((el) => document.activeElement === el),
    "Keyboard focus was not restored",
  );
  assert.equal((await stock(admin)).onHand, initial.onHand);
  let writes = 0;
  await dashboard.route("**/api/trpc/inventory.setOnHand*", async (route) => {
    writes++;
    await new Promise((resolve) => setTimeout(resolve, 900));
    await route.continue();
  });
  await editStock(dashboard, "0");
  await stockEditor(dashboard).press("Enter");
  await dashboard.getByRole("heading", { name: "Товары", exact: true }).first().click();
  await stockEditor(dashboard).waitFor({ state: "hidden" });
  assert.equal(writes, 1);
  assert.equal((await stock(admin)).onHand, 0);
  record("Double-click zero + slow response + Enter/blur save once; keyboard Escape cancels");
  await dashboard.unroute("**/api/trpc/inventory.setOnHand*");
  const manager = await login("manager");
  const second = await open(manager, `/products?storeId=${f.storeId}&q=${f.products[0].sku}`);
  await stockCell(second).waitFor();
  await editStock(dashboard, "19");
  await editStock(second, "3");
  await commitStock(second);
  const conflict = dashboard.waitForResponse(
    (response) => response.url().includes("inventory.setOnHand") && response.status() === 409,
  );
  await stockEditor(dashboard).press("Enter");
  await conflict;
  await stockEditor(dashboard).waitFor({ state: "hidden" });
  assert.equal((await stock(admin)).onHand, 3);
  await dashboard.screenshot({ path: `${directory}/stock-conflict.png` });
  record("Two browser sessions cannot silently overwrite a concurrent stock edit");
  let disconnected = true;
  await dashboard.route("**/api/trpc/inventory.setOnHand*", (route) => {
    if (disconnected) {
      disconnected = false;
      return route.abort("internetdisconnected");
    }
    return route.continue();
  });
  await dashboard.reload();
  await readyList(dashboard);
  await stockCell(dashboard).waitFor();
  await editStock(dashboard, String(initial.onHand + 2));
  await stockEditor(dashboard).press("Enter");
  await until(
    async () => !disconnected && (await stockEditor(dashboard).getAttribute("readonly")) === null,
    "Failed request stayed busy",
  );
  assert.equal((await stock(admin)).onHand, 3);
  assert.equal(await stockEditor(dashboard).inputValue(), String(initial.onHand + 2));
  // Leave time for the stock SSE event to overlap the post-save refresh.
  // The next edit must use the newly confirmed revision, not the previous one.
  await dashboard.route("**/api/trpc/products.bootstrap*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await commitStock(dashboard);
  assert.equal((await stock(admin)).onHand, initial.onHand + 2);
  await editStock(dashboard, String(initial.onHand));
  await commitStock(dashboard);
  assert.equal((await stock(admin)).onHand, initial.onHand);
  await dashboard.unroute("**/api/trpc/products.bootstrap*");
  record(
    "Network failure retains input; retry uses normal inventory service and restores fixture quantity",
  );
  await dashboard.goto(`${base}/inventory?storeId=${f.storeId}&stockFilter=negativeStock`);
  await dashboard.waitForFunction(listWorkspaceIsReady, "inventory-search");
  await until(
    async () =>
      (await dashboard.locator("[data-inventory-page-summary]").innerText()).includes(
        "отрицательных — 1",
      ),
    "Scoped inventory page summary did not load",
  );
  assert.equal(await dashboard.locator("#inventory-stock").innerText(), "Отрицательный остаток");
  await dashboard.screenshot({ path: `${directory}/active-inventory-filter.png` });
  record("Inventory filter deep link and explicitly page-scoped summaries agree");
  const productName = `UI form ${randomUUID().slice(0, 8)}`;
  const returnTo = `/products?storeId=${f.otherStoreId}&q=${encodeURIComponent(productName)}`;
  await dashboard.goto(
    `${base}/products/new?storeId=${f.otherStoreId}&returnTo=${encodeURIComponent(returnTo)}`,
  );
  const nameInput = dashboard.getByRole("textbox", { name: /^Название/ }).first();
  await nameInput.fill(productName);
  const unitSelector = dashboard.getByRole("combobox").filter({ hasText: /^шт\.?$/ });
  await unitSelector.waitFor();
  await dashboard.getByLabel("Цена продажи", { exact: true }).first().fill("19");
  let createRequests = 0;
  await dashboard.route("**/api/trpc/products.create*", async (route) => {
    createRequests++;
    if (createRequests === 1) return route.abort("internetdisconnected");
    await route.continue();
  });
  const save = dashboard.getByRole("button", { name: "Сохранить", exact: true });
  await save.click();
  await until(
    async () => createRequests === 1 && (await save.isEnabled()),
    "Product form did not recover after network error",
  );
  assert.equal(await nameInput.inputValue(), productName);
  assert.match(await unitSelector.innerText(), /^шт\.?$/);
  await dashboard.screenshot({
    path: `${directory}/product-form-network-error.png`,
    fullPage: true,
  });
  await save.click();
  await dashboard.waitForURL((url) => url.pathname === "/products");
  await readyList(dashboard);
  assert.equal(new URL(dashboard.url()).searchParams.get("storeId"), f.otherStoreId);
  assert.equal(new URL(dashboard.url()).searchParams.get("q"), productName);
  const created = await api(admin, "products.listIds", {
    storeId: f.otherStoreId,
    search: productName,
  });
  assert.equal(created.length, 1, "Product retry created duplicates or lost selected store");
  assert.equal(createRequests, 2);
  record(
    "Product form retains values on network failure; retry creates one product and restores list context",
  );
  await dashboard.goto(`${base}/pos?store=${f.otherStoreId}`);
  const posStore = dashboard.getByRole("combobox").and(dashboard.locator("#pos-entry-store"));
  await until(
    () => posStore.evaluateAll((fields) => fields.length === 1 && Boolean(fields[0].textContent?.includes("Ош"))),
    "POS store context did not load",
  );
  assert.equal(
    await dashboard.locator('main a[href*="/pos/sell"]').count(),
    0,
    "POS silently selected a register from another store",
  );
  record("POS respects the requested store when its register list is empty");
  await dashboard.goto(`${base}/inventory/receiving?storeId=${f.otherStoreId}`);
  await dashboard.getByRole("combobox", { name: "Магазин", exact: true }).waitFor();
  await dashboard.getByRole("searchbox", { name: "Найти товар", exact: true }).fill(productName);
  await dashboard
    .locator(".bazaar-doc-search-row button")
    .filter({ hasText: productName })
    .first()
    .click();
  await dashboard.locator('[data-receiving-input="quantity"]').fill("5");
  await dashboard.locator('[data-receiving-input="unitCost"]').fill("0");
  await clearOfBaam(
    dashboard,
    dashboard.getByRole("button", { name: "Провести оприходование", exact: true }),
  );
  await dashboard.screenshot({ path: `${directory}/receiving-ready.png`, fullPage: true });
  await dashboard.getByRole("button", { name: "Провести оприходование", exact: true }).click();
  await dashboard.waitForURL("**/inventory/movements/**");
  const quantity = async (storeId: string) => {
    const data = await api(admin, "inventory.list", { storeId, search: productName });
    return data.items.find(
      (item: { snapshot: { productId: string } }) => item.snapshot.productId === created[0],
    )?.snapshot.onHand;
  };
  assert.equal(await quantity(f.otherStoreId), 5);
  await dashboard.goto(
    `${base}/inventory/transfers?fromStoreId=${f.otherStoreId}&toStoreId=${f.emptyStoreId}`,
  );
  await dashboard.getByRole("combobox", { name: "Куда", exact: true }).click();
  await dashboard.getByRole("option", { name: "Новый магазин", exact: true }).click();
  await dashboard
    .getByRole("searchbox", { name: "Найти товар в источнике", exact: true })
    .fill(productName);
  await dashboard
    .locator(".bazaar-doc-search-row button")
    .filter({ hasText: productName })
    .first()
    .click();
  await dashboard.locator('[data-transfer-input="quantity"]').fill("2");
  await dashboard.getByRole("button", { name: "Провести перемещение", exact: true }).click();
  await dashboard.waitForURL("**/inventory/movements/**");
  assert.equal(await quantity(f.otherStoreId), 3);
  assert.equal(await quantity(f.emptyStoreId), 2);
  await dashboard.screenshot({ path: `${directory}/transfer-result.png`, fullPage: true });
  record(
    "Normal receiving accepts zero cost; transfer opens its document and agrees with both stores",
  );
  // Register setup uses the normal authenticated service; the sale itself is entered in the UI.
  const register = await api(
    admin,
    "pos.registers.create",
    { storeId: f.emptyStoreId, name: productName, code: randomUUID().slice(0, 8) },
    true,
  );
  await api(
    admin,
    "pos.shifts.open",
    { registerId: register.id, openingCashKgs: 0, idempotencyKey: randomUUID() },
    true,
  );
  await dashboard.goto(`${base}/pos/sell?registerId=${register.id}`);
  const customerSelector = dashboard
    .getByRole("button", { name: "Розничный покупатель", exact: true })
    .first();
  await until(() => customerSelector.isEnabled(), "POS customer selector is not ready");
  await customerSelector.click();
  const customerSearch = dashboard.getByPlaceholder("Поиск клиента по имени или телефону");
  await customerSearch.waitFor();
  const customerDropdown = customerSearch.locator('xpath=ancestor::*[@role="dialog"][1]');
  await until(async () => {
    const trigger = await customerSelector.boundingBox();
    const dropdown = await customerDropdown.boundingBox();
    return Boolean(
      trigger &&
      dropdown &&
      Math.abs(trigger.width - dropdown.width) < 2 &&
      Math.abs(trigger.x - dropdown.x) < 2,
    );
  }, "POS customer dropdown does not match the selector width");
  await customerSearch.click();
  assert.ok(await customerSearch.isVisible(), "Clicking inside closed the customer dropdown");
  await dashboard.keyboard.press("Escape");
  await customerSearch.waitFor({ state: "hidden" });
  await until(
    () => customerSelector.evaluate((element) => element === document.activeElement),
    "Escape did not restore focus to the customer selector",
  );
  await customerSelector.click();
  await customerSearch.waitFor();
  await dashboard
    .getByRole("combobox", { name: "Поиск по названию, SKU или штрихкоду", exact: true })
    .click();
  await customerSearch.waitFor({ state: "hidden" });
  record("POS customer dropdown matches its selector and closes on outside click and Escape");
  await dashboard
    .getByRole("combobox", { name: "Поиск по названию, SKU или штрихкоду", exact: true })
    .fill(productName);
  // The first item is visible before the receipt exists on the server.
  // A cashier can already enter a discount during that network delay.
  const createDraftRoute = /\/api\/trpc\/[^?]*pos\.sales\.createDraft/;
  let releaseDraft!: () => void;
  const draftGate = new Promise<void>((resolve) => { releaseDraft = resolve; });
  let draftRequested = false;
  await dashboard.route(createDraftRoute, async (route) => {
    draftRequested = true;
    await draftGate;
    await route.continue();
  });
  try {
    await dashboard
      .locator(`[data-product-id="${created[0]}"]`)
      .getByRole("button", { name: "Добавить", exact: true })
      .click();
    await until(async () => draftRequested, "Expected the new receipt request to be pending");
    await dashboard.getByRole("button", { name: "Добавить скидку", exact: false }).click();
    await dashboard.getByRole("button", { name: "Процент", exact: true }).click();
    await dashboard.getByRole("textbox", { name: "Скидка на чек", exact: true }).fill("20");
    const applyDiscount = dashboard.getByRole("button", { name: "Применить скидку", exact: true });
    await applyDiscount.click();
    await until(() => applyDiscount.isDisabled(), "Discount must wait for the new receipt");
  } finally {
    releaseDraft();
    await dashboard.unroute(createDraftRoute);
  }
  await until(async () => {
    const draft = await api(admin, "pos.sales.activeDraft", { registerId: register.id });
    if (!draft?.id) return false;
    const receipt = await api(admin, "pos.sales.get", { saleId: draft.id });
    return receipt.subtotalKgs > 0 && receipt.discountKgs === Math.round(receipt.subtotalKgs * 20) / 100;
  }, "The percentage discount was lost during receipt creation");
  await dashboard.getByRole("button", { name: /^Скидка / }).click();
  await dashboard.getByRole("button", { name: "Убрать скидку", exact: true }).click();
  await until(async () => {
    const draft = await api(admin, "pos.sales.activeDraft", { registerId: register.id });
    return draft?.id && (await api(admin, "pos.sales.get", { saleId: draft.id })).discountKgs === 0;
  }, "The original checkout must be restored");
  record("Percentage discount persists when applied before the receipt is created");
  const complete = dashboard.getByRole("button", { name: "Завершить продажу", exact: true });
  await complete.waitFor();
  await until(() => complete.isEnabled(), "Checkout is not ready");
  await verifyPosCheckoutLayout(dashboard, directory);
  await verifyPosPaymentChoices(dashboard);
  assert.equal(await dashboard.locator("[data-baam-launcher], [data-baam-drawer]").count(), 0);
  await dashboard.screenshot({ path: `${directory}/pos-checkout.png` });
  await complete.click();
  await until(
    async () => (await quantity(f.emptyStoreId)) === 1,
    "POS sale did not reach the normal stock ledger",
  );
  await dashboard
    .getByText(/Продажа.*завершена/)
    .filter({ visible: true })
    .first()
    .waitFor();
  record(
    "POS offers cash/cashless only and completes a cashless sale through the normal stock ledger",
  );
  const completedReceipts = await api(admin, "pos.sales.list", {
    registerId: register.id, statuses: ["COMPLETED"], page: 1, pageSize: 1,
  });
  const completedReceiptId = completedReceipts.items[0].id;
  await verifyPosReceiptEditing(dashboard, base, register.id,
    () => api(admin, "pos.sales.get", { saleId: completedReceiptId }));
  record("History and journal open the same receipt correction; reload, saved prices/payments and mobile entry work");
  const touchContext = await login("admin", true);
  const touchPage = await touchContext.newPage();
  for (const width of [1024, 390]) {
    await touchPage.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await touchPage.goto(`${base}/pos/sell?registerId=${register.id}`, { timeout: 60_000 });
    if (width === 390) await touchPage.getByRole("button", { name: "Добавить товары", exact: true }).click();
    await verifyPosSearchSelection(touchPage, true);
    await verifyPosCatalogImages(touchPage);
    await touchPage.screenshot({ path: `${directory}/pos-search-touch-${width}.png` });
    record(`POS ${width}px touch: first tap selects, second tap edits, re-entry and clear work`);
  }
  await touchContext.close();
  for (const [role, context] of [
    ["admin", admin],
    ["manager", manager],
  ] as const) {
    for (const path of ["/inventory", "/pos"]) {
      const p = await open(context, path);
      await p.getByRole("button", { name: /BAAM/ }).first().waitFor();
      await p.close();
    }
    record(`${role}: BAAM remains accessible on Inventory and POS`);
  }
  for (const role of ["staff", "cashier"]) {
    const context = await login(role);
    const p = await open(context, "/pos");
    await p.getByRole("heading").first().waitFor();
    assert.equal(await p.getByRole("button", { name: /BAAM/ }).count(), 0);
    const forbidden = await context.request.get(
      `${base}/api/trpc/dashboard.bootstrap?input=${encodeURIComponent(JSON.stringify({ json: { storeId: f.storeId } }))}`,
    );
    assert.equal(forbidden.status(), 403);
    await p.goto(base + "/inventory");
    await p.waitForURL("**/pos*");
    if (role === "cashier") {
      await p.goto(base + `/products?storeId=${f.storeId}&q=${f.products[0].sku}`);
      await stockCell(p).waitFor();
      await stockCell(p).dblclick();
      assert.equal(await stockEditor(p).count(), 0);
    }
    await context.close();
    record(`${role}: role boundaries and read-only cells preserved`);
  }
  await second.close();
  await manager.close();
  await dashboard.setViewportSize({ width: 390, height: 844 });
  await dashboard.goto(`${base}/products?storeId=${f.storeId}`);
  await readyList(dashboard);
  const dockedAssistant = dashboard.locator("[data-baam-mobile-slot] [data-baam-launcher]");
  await dockedAssistant.waitFor();
  await dashboard.evaluate(() => window.scrollTo(0, 500));
  await until(async () => {
    const box = await dockedAssistant.boundingBox();
    return Boolean(box && box.y >= 0 && box.y < 100);
  }, "Mobile assistant must remain in the header while the list scrolls");
  await dashboard.evaluate(() => window.scrollTo(0, 0));
  const viewOptions = dashboard.getByRole("button", { name: "Вид списка", exact: true });
  await viewOptions.click();
  await dashboard.getByRole("button", { name: "Сохранить вид", exact: true }).waitFor();
  await viewOptions.click();
  const more = dashboard
    .locator("[data-native-bottom-nav]")
    .getByRole("button", { name: "Ещё", exact: true });
  await more.click();
  const menu = dashboard.getByRole("dialog");
  await menu.waitFor();
  assert.equal(await menu.evaluate((element) => element.contains(document.activeElement)), true);
  await dashboard.screenshot({ path: `${directory}/mobile-menu.png` });
  await dashboard.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await until(
    async () => more.evaluate((element) => element === document.activeElement),
    "Mobile menu lost trigger focus",
  );
  const mobileBaam = await openMobileBaam(dashboard);
  await dashboard.screenshot({ path: `${directory}/mobile-baam.png` });
  await returnFromMobileBaam(dashboard, mobileBaam.returnTo, "Назад");
  record("Mobile list options, modal menu focus/Escape and full-page BAAM return remain usable");
  await dashboard.setViewportSize({ width: 1440, height: 1000 });
  // The web dashboard seeds its entry from the server response, so the client
  // bootstrap query only runs for the native fallback path. Exercise the
  // error/retry state under a native user agent, where bootstrap is the
  // primary client fetch and the injected failure reaches the real query.
  const nativeUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1 BazaarNativeIOS/1.1.0";
  const nativeContext = await login("manager", false, nativeUserAgent);
  const nativeDashboard = await nativeContext.newPage();
  let dashboardFailures = 0;
  const dashboardEndpoint = "**/api/trpc/*dashboard.bootstrap*";
  await nativeDashboard.route(dashboardEndpoint, (route) => {
    dashboardFailures += 1;
    return route.abort("failed");
  });
  await nativeDashboard.goto(`${base}/dashboard?storeId=${f.storeId}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const retry = nativeDashboard.getByRole("button", { name: "Повторить", exact: true });
  await retry.waitFor({ timeout: 60_000 });
  assert.equal(
    await nativeDashboard.locator("[data-dashboard-kpi]").count(),
    0,
    "Failure was presented as zero data",
  );
  await nativeDashboard.screenshot({ path: `${directory}/dashboard-error.png` });
  assert.ok(dashboardFailures > 0, "The request failure was not injected");
  await nativeDashboard.unroute(dashboardEndpoint);
  await retry.click();
  await nativeDashboard.locator("[data-dashboard-kpi]").first().waitFor();
  await nativeContext.close();
  record("Dashboard distinguishes a failed request from zero data and recovers with retry");
  await dashboard.goto(`${base}/inventory/movements?storeId=${f.storeId}`);
  const dateHeader = dashboard.getByRole("columnheader", { name: "Дата", exact: true });
  await dateHeader.waitFor();
  for (const direction of ["ascending", "descending", "ascending", "descending"]) {
    await dateHeader.getByRole("button").click();
    await until(
      async () => (await dateHeader.getAttribute("aria-sort")) === direction,
      `Document sorting did not switch to ${direction}`,
    );
  }
  await dashboard.screenshot({ path: `${directory}/movements-sorting.png` });
  record("Document journal sorting switches both directions repeatedly without losing its store");
  for (const [path, procedure, selector] of [
    ["/customers", "customers.list", "#customer-search"],
    ["/purchase-orders", "purchaseOrders.list", 'input[type="search"]'],
    ["/sales/orders", "salesOrders.list", 'input[type="search"]'],
  ]) {
    await dashboard.goto(base + path);
    const search = dashboard.locator("main").locator(selector).filter({ visible: true });
    await search.waitFor();
    const query = "no-matches-router-regression";
    const filtered = dashboard.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.includes(procedure) && (url.searchParams.get("input") ?? "").includes(query)
      );
    });
    await search.fill(query);
    assert.equal((await filtered).status(), 200);
    assert.equal(await search.inputValue(), query);
    assert.equal(new URL(dashboard.url()).searchParams.get("search"), query);
    await dashboard.reload();
    await search.waitFor();
    assert.equal(await search.inputValue(), query);
  }
  record(
    "Customer, purchase and sales order search updates server results immediately and survives reload",
  );
  for (const check of await verifySearchInputs(dashboard, base, f, `${directory}/search`)) record(check);
  const withEditorPage = async <T>(verify: (page: Page) => Promise<T>) => {
    // Each scenario owns its navigation. A previous POS route can still replace its URL.
    const page = await admin.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      return await verify(page);
    } finally {
      await page.close();
    }
  };
  await withEditorPage((page) => verifyProductEditor(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/product-editor`));
  for (const check of await withEditorPage((page) => verifyFractionalQuantities(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/fractional`))) record(check);
  for (const check of await withEditorPage((page) => verifyProductBarcodeTransfer(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/barcode-transfer`))) record(check);
  for (const check of await withEditorPage((page) => verifyProductUnitChange(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/unit-change`))) record(check);
  for (const check of await verifyProductCameraSearch(admin, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/camera-search`)) record(check);
  for (const check of await withEditorPage((page) => verifyInventoryMinStock(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/min-stock`))) record(check);
  for (const check of await withEditorPage((page) => verifyStockCountSearch(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/stock-count-search`))) record(check);
  for (const check of await withEditorPage((page) => verifyImportConnections(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/import-connect`))) record(check);
  for (const check of await withEditorPage((page) => verifyReceivingSelection(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/receiving-selection`))) record(check);
  for (const check of await withEditorPage((page) => verifyStoreVisibilityAndTransfer(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/store-visibility-transfer`))) record(check);
  for (const check of await withEditorPage((page) => verifyPosPhotoAndWholesale(page, base, f, (name, input, mutation) => api(admin, name, input, mutation), `${directory}/photo-wholesale`))) record(check);
  record("Product create/edit sections match; retail validation, feature toggles and full mobile names work");
  assert.deepEqual(errors, []);
} catch (error) {
  failure = error instanceof Error ? error.stack : String(error);
  console.error(failure);
  for (const [index, context] of browser.contexts().entries())
    for (const page of context.pages()) {
      console.log(
        "Failure page",
        page.url(),
        (await page.locator("body").innerText()).slice(-2500),
      );
      await page.screenshot({ path: `${directory}/failure-${index}.png` });
    }
  process.exitCode = 1;
} finally {
  await writeFile(`${directory}/report.json`, JSON.stringify({ checks, errors, failure }, null, 2));
  await browser.close();
}
