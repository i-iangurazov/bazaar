// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CategoryConfirmation } from "@/app/(app)/operations/integrations/m-market/catalog-drafts";
import type { DraftSummary } from "@/lib/mMarketDraft";
import ru from "../../messages/ru.json";

const mutateAsync = vi.hoisted(() => vi.fn());
vi.mock("@/lib/trpc", () => ({
  trpc: {
    mMarket: {
      drafts: {
        confirmCategory: { useMutation: () => ({ mutateAsync, isLoading: false, isError: false }) },
        categories: {
          useQuery: () => ({
            data: [{ id: 3948, name: "Лейки для душа", path: "Сантехника › Лейки для душа" }],
          }),
        },
      },
    },
  },
}));

function member(productId: string, name: string, key: string, label: string) {
  const row: DraftSummary = {
    productId,
    revision: 2,
    missing: ["category"],
    stale: false,
    aiUsed: true,
    photoCheck: false,
    difference: null,
    categoryCheck: true,
    templateCheck: false,
    brand: "",
    canConfirmMaker: false,
    canMatchCategory: false,
    categoryGroup: { key, label },
  };
  return { row, product: { productId, name, sku: `SKU-${productId}` } };
}

describe("MMarket category group review", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  it("requires a leaf and explicit selection, retaining only chosen members of the active group", async () => {
    const close = vi.fn();
    mutateAsync.mockResolvedValue({ updated: 1 });
    const firstGroup = "a".repeat(64);
    render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
        <CategoryConfirmation
          members={[
            member("1", "Лейка 864", firstGroup, "лейка"),
            member("2", "Лейка 969", firstGroup, "лейка"),
            member("3", "Кран 20", "b".repeat(64), "кран"),
          ]}
          close={close}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByText("Кран 20")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Подтвердить категорию · 0" }).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Лейка 864/ }));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Подтвердить категорию · 1" }).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Выберите категорию" }));
    fireEvent.click(screen.getByRole("button", { name: /Лейки для душа/ }));
    expect(screen.getByRole("checkbox", { name: /Лейка 864/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить категорию · 1" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(true, ["1"]));
    expect(mutateAsync).toHaveBeenCalledWith({
      groupKey: firstGroup,
      categoryId: 3948,
      confirmed: true,
      targets: [{ productId: "1", revision: 2 }],
    });
  });
});
