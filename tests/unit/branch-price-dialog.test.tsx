// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BranchPriceDialog } from "@/components/products/branch-price-dialog";
import ru from "../../messages/ru.json";

const mock = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), applied: vi.fn() }));

vi.mock("@/lib/trpc", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    trpc: {
      storePrices: {
        previewBranchPrices: { useMutation: () => useMutation(mock.preview) },
        applyBranchPrices: { useMutation: () => useMutation(mock.apply) },
      },
    },
  };
});

const source = { id: "warehouse", name: "Главный склад" };
const branch = { id: "branch", name: "Филиал №1" };
const product = { id: "handle-50", name: "Ручка 50 см" };

const summary = {
  storeId: branch.id,
  name: branch.name,
  updatedProducts: 1,
  missingProducts: 0,
  unchangedProducts: 0,
  protectedFields: 0,
  missingSourceFields: 0,
};
const review = { reviewKey: "review-1", updated: 1, stores: [summary], examples: [] };

function mount(products = [product], wholesaleEnabled = true) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } }, logger: {
    log: console.log, warn: console.warn, error: () => {},
  } });
  return render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <QueryClientProvider client={client}>
        <BranchPriceDialog
          open
          onOpenChange={vi.fn()}
          sourceStoreId={source.id}
          sourceStoreName={source.name}
          products={products}
          stores={[source, branch]}
          wholesaleEnabled={wholesaleEnabled}
          onApplied={mock.applied}
        />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const reviewButton = () => screen.getByRole("button", { name: "Проверить изменения" });
const saveButton = () => screen.getByRole("button", { name: "Сохранить цены" });

function selectBranch() {
  fireEvent.click(screen.getByRole("checkbox", { name: branch.name }));
}

function typeRetail(price: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Розничная цена" }), { target: { value: price } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mock.preview.mockResolvedValue(review);
  mock.apply.mockResolvedValue({ updated: 1 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("branch price review and confirmation", () => {
  it("requires explicit stores and a valid amount, then saves the confirmed amount in som", async () => {
    mount();
    expect(reviewButton()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Главный склад/ }));
    selectBranch();
    typeRetail("180,351");
    expect(reviewButton()).toHaveProperty("disabled", true);
    expect(screen.getByRole("textbox", { name: "Розничная цена" }).getAttribute("aria-invalid")).toBe("true");
    typeRetail("180,35");
    fireEvent.click(reviewButton());
    await screen.findByRole("heading", { name: "Что изменится" });
    const input = {
      sourceStoreId: source.id,
      targetStoreIds: [source.id, branch.id],
      productIds: [product.id],
      change: { kind: "SET", retailPriceKgs: 180.35 },
    };
    expect(mock.preview).toHaveBeenCalledWith(input);
    expect(mock.apply).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await screen.findByRole("heading", { name: "Цены сохранены" });
    expect(mock.apply).toHaveBeenCalledWith({
      ...input, reviewKey: review.reviewKey, idempotencyKey: expect.any(String),
    });
    expect(mock.applied).toHaveBeenCalledWith(1);
  });

  it("copies each of ten cards from the source and shows that only eight already belong to the branch", async () => {
    const products = Array.from({ length: 10 }, (_, index) => ({ id: `card-${index}`, name: `Товар ${index}` }));
    mock.preview.mockResolvedValue({
      ...review,
      updated: 8,
      stores: [{ ...summary, updatedProducts: 8, missingProducts: 2, protectedFields: 1, missingSourceFields: 1 }],
    });
    mount(products);
    expect(screen.queryByRole("checkbox", { name: /Главный склад/ })).toBeNull();
    selectBranch();
    fireEvent.click(screen.getByRole("checkbox", { name: "Розничная цена" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Оптовая цена" }));
    fireEvent.click(reviewButton());
    await screen.findByText("Карточек к обновлению: 8");
    expect(screen.getByText("Вне ассортимента: 2")).toBeTruthy();
    expect(screen.getByText("Цен из общего прайс-листа: 1")).toBeTruthy();
    expect(screen.getByText("Не задано цен в источнике: 1")).toBeTruthy();
    expect(mock.preview).toHaveBeenCalledWith({
      sourceStoreId: source.id,
      targetStoreIds: [branch.id],
      productIds: products.map(({ id }) => id),
      change: { kind: "COPY", retail: true, wholesale: true },
    });
  });

  it("requires a fresh review after the server rejects an outdated approval", async () => {
    mock.apply.mockRejectedValueOnce(new Error("branchPriceReviewStale"));
    mock.preview.mockResolvedValueOnce(review).mockResolvedValueOnce({ ...review, reviewKey: "review-2" });
    mount([product], false);
    expect(screen.queryByRole("textbox", { name: "Оптовая цена" })).toBeNull();
    selectBranch();
    typeRetail("0");
    fireEvent.click(reviewButton());
    await screen.findByRole("heading", { name: "Что изменится" });
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toContain(ru.errors.branchPriceReviewStale);
    expect(screen.queryByRole("button", { name: "Сохранить цены" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Проверить заново" }));
    fireEvent.click(await screen.findByRole("button", { name: "Сохранить цены" }));
    await screen.findByRole("heading", { name: "Цены сохранены" });
    expect(mock.preview.mock.calls[1]).toEqual(mock.preview.mock.calls[0]);
    expect(mock.apply.mock.calls[1][0].reviewKey).toBe("review-2");
    expect(mock.apply.mock.calls[1][0].idempotencyKey).not.toBe(mock.apply.mock.calls[0][0].idempotencyKey);
  });

  it("offers a retry of the same confirmed operation after a lost response", async () => {
    mock.apply.mockRejectedValueOnce(new Error("Network response lost"));
    mount();
    selectBranch();
    typeRetail("120");
    fireEvent.click(reviewButton());
    await screen.findByRole("heading", { name: "Что изменится" });
    fireEvent.click(saveButton());
    fireEvent.click(await screen.findByRole("button", { name: "Повторить сохранение" }));
    await screen.findByRole("heading", { name: "Цены сохранены" });
    expect(mock.apply.mock.calls[1]).toEqual(mock.apply.mock.calls[0]);
    expect(mock.applied).toHaveBeenCalledOnce();
  });
});
