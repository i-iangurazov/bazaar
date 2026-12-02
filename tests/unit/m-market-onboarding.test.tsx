// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MMarketCatalogExportReview,
  type MMarketCatalogReview,
} from "@/app/(app)/operations/integrations/m-market/catalog-export-review";
import { MMarketSetupNavigator } from "@/app/(app)/operations/integrations/m-market/setup-navigator";
import { TooltipProvider } from "@/components/ui/tooltip";
import ru from "../../messages/ru.json";

afterEach(cleanup);

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
    <TooltipProvider>{children}</TooltipProvider>
  </NextIntlClientProvider>
);

const review: MMarketCatalogReview = {
  generatedAt: new Date("2026-12-02T00:00:00.000Z"),
  reviewKey: "a".repeat(64),
  canExport: true,
  store: null,
  catalogStores: [{ storeId: "bazaar-fixture", storeName: "Проверочный магазин", externalStoreId: "17" }],
  summary: {
    mode: "IN_STOCK_ONLY",
    storesTotal: 1,
    storesMapped: 1,
    productsConsidered: 2,
    productsReady: 2,
    productsFailed: 0,
  },
  blockers: { total: 0, byCode: {}, missingStoreMappings: [] },
  warnings: { total: 0, byCode: {}, global: [] },
  failedProducts: [],
  readyProductIds: ["product-1", "product-2"],
  validationResults: [],
  cooldown: { active: false, remainingSeconds: 0, nextAllowedAt: null },
  specValidationMode: "SEND_AS_IS",
};

describe("MMarket setup screen", () => {
  it("takes a new seller to official registration and marks the current step", () => {
    render(
      <MMarketSetupNavigator step="connection" canManageConnection hasStores hasToken={false} />,
      { wrapper },
    );

    expect(screen.getByRole("link", { name: "Регистрация продавца" }).getAttribute("href"))
      .toBe("https://crm.m-market.kg/register");
    expect(screen.getByRole("link", { name: "Ввести токен" }).getAttribute("href"))
      .toBe("#m-market-connection");
    expect(screen.getByRole("link", { name: /^Кабинет$/ }).getAttribute("aria-current"))
      .toBe("step");
  });

  it("directs a store-scoped manager to an administrator for the token", () => {
    render(
      <MMarketSetupNavigator step="connection" canManageConnection={false} hasStores hasToken={false} />,
      { wrapper },
    );

    expect(screen.getByText(ru.mMarketSettings.setup.administrator.connection)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Ввести токен" })).toBeNull();
    expect(screen.getByRole("link", { name: "Кабинет продавца" })).toBeTruthy();
  });

  it("shows the branch and zero-stock consequence before sending the full catalogue", () => {
    const onSend = vi.fn();
    render(
      <MMarketCatalogExportReview
        open
        onOpenChange={vi.fn()}
        review={review}
        live
        error={undefined}
        loading={false}
        sending={false}
        canSend
        cooldownSeconds={0}
        onRecheck={vi.fn()}
        onSend={onSend}
      />,
      { wrapper },
    );

    expect(screen.getByRole("dialog", { name: "Проверить перед отправкой" })).toBeTruthy();
    expect(screen.getByText("Проверочный магазин")).toBeTruthy();
    expect(screen.getByText("Филиал 17")).toBeTruthy();
    expect(screen.getByText("Рабочий")).toBeTruthy();
    expect(screen.getByText(ru.mMarketSettings.export.ruleFullSync)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Отправить весь каталог" }));
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("offers a fresh review after the countdown and keeps the old review from sending", () => {
    const onRecheck = vi.fn();
    const onSend = vi.fn();
    render(
      <MMarketCatalogExportReview
        open
        onOpenChange={vi.fn()}
        review={{ ...review, cooldown: { ...review.cooldown, active: true } }}
        live={false}
        error={undefined}
        loading={false}
        sending={false}
        canSend={false}
        cooldownSeconds={0}
        onRecheck={onRecheck}
        onSend={onSend}
      />,
      { wrapper },
    );

    const send = screen.getByRole("button", { name: "Отправить весь каталог" });
    expect(send.hasAttribute("disabled")).toBe(true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Обновить проверку" }));
    expect(onRecheck).toHaveBeenCalledOnce();
  });

  it("shows a bounded list of failed cards with the SKU and a repair link", () => {
    const failedProducts: MMarketCatalogReview["failedProducts"] = Array.from({ length: 9 }, (_, index) => ({
      productId: `failed-${index + 1}`,
      sku: `TEST-FAIL-${index + 1}`,
      name: `Товар с ошибкой ${index + 1}`,
      issues: ["INVALID_IMAGES_COUNT"],
      warnings: [],
    }));
    render(
      <MMarketCatalogExportReview
        open
        onOpenChange={vi.fn()}
        review={{
          ...review,
          canExport: false,
          summary: { ...review.summary, productsFailed: failedProducts.length },
          failedProducts,
        }}
        live={false}
        error={undefined}
        loading={false}
        sending={false}
        canSend={false}
        cooldownSeconds={0}
        onRecheck={vi.fn()}
        onSend={vi.fn()}
      />,
      { wrapper },
    );

    expect(screen.getByText(/TEST-FAIL-1/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Открыть карточку Товар с ошибкой 1$/ })
      .getAttribute("href")).toBe("/products/failed-1");
    expect(screen.queryByText(/TEST-FAIL-9/)).toBeNull();
    expect(screen.getByRole("link", { name: /Показано 8 из 9/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Отправить весь каталог" }).hasAttribute("disabled")).toBe(true);
  });
});
