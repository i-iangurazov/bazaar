// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { Moderation } from "@/app/(app)/operations/integrations/m-market/import-review";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CatalogReview } from "@/app/(app)/operations/integrations/m-market/catalog-review";
import ru from "../../messages/ru.json";

const mock = vi.hoisted(() => ({
  send: vi.fn(),
  partial: vi.fn(),
  refetch: vi.fn(),
  compare: vi.fn(),
  reset: vi.fn(),
  repeat: false,
  cooldown: false,
  omitted: 0,
  suspicious: false,
  count: 1,
  readPage: vi.fn(),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/trpc", () => {
  const review = (checked: boolean) => ({
    fingerprint: "a".repeat(64),
    reviewId: checked ? "compared" : "initial",
    expiresAt: Date.now() + 600_000,
    listingCount: mock.count,
    retainedCount: mock.repeat ? 1 : 0,
    retainedExample: mock.repeat ? "TEST-1" : undefined,
    zeroCount: mock.repeat ? 1 : 0,
    failedCount: mock.omitted,
    suspiciousPriceCount: mock.suspicious ? 1 : 0,
    pairCount: mock.count * 2,
    firstPage: {
      filteredCount: mock.count,
      missing: [],
      failedProducts: mock.omitted
        ? [
            {
              productId: "bad",
              sku: "TEST-BAD",
              name: "Без цены",
              issues: [mock.suspicious ? "SUSPICIOUS_PRICE" : "MISSING_PRICE"],
            },
          ]
        : [],
      listings: [
        {
          sku: "TEST-1",
          name: "Тестовый товар",
          price: 125.45,
          stock: [
            { branch_id: "017", quantity: 19 },
            { branch_id: "018", quantity: 24 },
          ],
        },
      ],
    },
    branches: [
      { name: "Магазин А", branchId: "017" },
      { name: "Магазин Б", branchId: "018" },
    ],
    canExport: checked,
    canExportReady: checked,
    omitted: mock.omitted,
    cooldown: { active: mock.cooldown, remainingSeconds: mock.cooldown ? 10 : 0 },
    coverage: {
      status: checked ? "matched" : "required",
      allowEmpty: true,
      missingCount: 0,
      added: 2,
      changed: 0,
      unchanged: 0,
    },
  });
  return {
    trpc: {
      mMarket: {
        reviewPage: { useMutation: () => ({ mutateAsync: mock.readPage }) },
        review: { useQuery: () => ({ data: review(false), refetch: mock.refetch }) },
        reviewSeller: {
          useMutation: () => ({
            data: mock.compare.mock.calls.length ? review(true) : undefined,
            mutateAsync: mock.compare,
            reset: mock.reset,
          }),
        },
        exportNow: { useMutation: () => ({ mutateAsync: mock.send }) },
        exportReadyNow: { useMutation: () => ({ mutateAsync: mock.partial }) },
      },
    },
  };
});
const { seller, channel } = ru.mMarketDrafts;
const mount = () =>
  render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <CatalogReview storeId="store" close={vi.fn()} exported={vi.fn()} />
    </NextIntlClientProvider>,
  );

describe("MMarket seller review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.repeat = false;
    mock.cooldown = false;
    mock.omitted = 0;
    mock.suspicious = false;
    mock.count = 1;
    mock.send.mockResolvedValue({ job: { status: "QUEUED" } });
  });
  afterEach(cleanup);

  it("opens the exact rejected seller SKU from a combined report without exporting", async () => {
    const find = vi.fn();
    const { container } = render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
        <TooltipProvider>
          <Moderation skus={["00123", "123"]} onFind={find} />
        </TooltipProvider>
      </NextIntlClientProvider>,
    );
    const csv = [
      "Артикул продавца;ID филиала;Остаток;Цена;Статус;Причина",
      "00123;017;4;135;Отклонён;Водяной знак",
      "123;018;1;135;approved;",
    ].join("\n");
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const read = (text: string) =>
      fireEvent.change(input, {
        target: { files: [{ size: text.length, text: async () => text }] },
      });
    read(csv);
    expect(await screen.findByText("Водяной знак")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Найти в каталоге · 00123/ }));
    expect(find).toHaveBeenCalledWith("00123");
    read(csv + "\ninvalid;row");
    await screen.findByRole("alert");
    expect(screen.queryByText("Водяной знак")).toBeNull();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("requires a distinct category choice and resets consent when it is withdrawn", async () => {
    mock.repeat = true;
    mount();
    expect(screen.getByText(/Нулевой остаток/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("TEST-1");
    fireEvent.click(screen.getByRole("checkbox", { name: seller.first }));
    fireEvent.click(screen.getByRole("checkbox", { name: seller.confirmEmpty }));
    fireEvent.click(screen.getByRole("button", { name: seller.compare }));
    const keep = await screen.findByRole("checkbox", { name: /Сохранить прежнюю категорию/ });
    const confirm = screen.getByRole<HTMLButtonElement>("checkbox", { name: channel.confirm });
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: channel.send.replace("{count}", "1"),
    });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(keep);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect(send.disabled).toBe(false);
    fireEvent.click(keep);
    expect(send.disabled).toBe(true);
    expect(confirm.getAttribute("aria-checked")).toBe("false");
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("presents both branches and the omission warning before accepting a seller confirmation", async () => {
    mount();
    expect(screen.getByRole("dialog", { name: channel.full })).toBeTruthy();
    expect(screen.getByText(channel.warning)).toBeTruthy();
    expect(screen.getByText("Магазин А")).toBeTruthy();
    expect(screen.getByText("Магазин Б")).toBeTruthy();
    expect(screen.getByText("19")).toBeTruthy();
    expect(screen.getByText("24")).toBeTruthy();
    expect(screen.queryByText(channel.confirm)).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: seller.first }));
    const compare = screen.getByRole<HTMLButtonElement>("button", { name: seller.compare });
    expect(compare.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: seller.confirmEmpty }));
    fireEvent.click(compare);
    const confirm = await screen.findByRole("checkbox", { name: channel.confirm });
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: channel.send.replace("{count}", "1"),
    });
    expect(send.disabled).toBe(true);
    expect(mock.send).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    fireEvent.click(send);
    await waitFor(() => expect(mock.send).toHaveBeenCalledOnce());
    expect(mock.send).toHaveBeenCalledWith({
      storeId: "store",
      fingerprint: "a".repeat(64),
      confirmed: true,
      snapshot: mock.compare.mock.calls[0][0].snapshot,
    });
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("uses the compared review ID for pagination and clears the previous consent", async () => {
    const scrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    onTestFinished(() => {
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
    });
    mock.count = 11;
    mock.readPage.mockResolvedValue({
      filteredCount: 11,
      listings: [
        {
          sku: "TEST-11",
          name: "Последний товар",
          price: 5,
          stock: [{ branch_id: "017", quantity: 1 }],
        },
      ],
      failedProducts: [],
      missing: [],
    });
    mount();
    fireEvent.click(screen.getByRole("checkbox", { name: seller.first }));
    fireEvent.click(screen.getByRole("checkbox", { name: seller.confirmEmpty }));
    fireEvent.click(screen.getByRole("button", { name: seller.compare }));
    const confirm = await screen.findByRole("checkbox", { name: channel.confirm });
    fireEvent.click(confirm);
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: channel.send.replace("{count}", "11"),
    });
    expect(send.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: ru.common.pagination.next }));
    await waitFor(() => expect(mock.readPage).toHaveBeenCalledOnce());
    expect(mock.readPage).toHaveBeenCalledWith(
      expect.objectContaining({ reviewId: "compared", page: 2, fingerprint: "a".repeat(64) }),
    );
    expect(screen.getAllByText("TEST-11").length).toBeGreaterThan(0);
    expect(send.disabled).toBe(true);
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("refreshes the preview after a cooldown without reusing a confirmation", () => {
    mock.cooldown = true;
    mount();
    fireEvent.click(screen.getByRole("button", { name: channel.retry }));
    expect(mock.refetch).toHaveBeenCalledOnce();
    expect(mock.reset).toHaveBeenCalledOnce();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("flags a suspicious price before opening the skipped SKU list", () => {
    mock.omitted = 1;
    mock.suspicious = true;
    mount();
    expect(screen.getByText(channel.suspiciousPrices.replace("{count}", "1"))).toBeTruthy();
    fireEvent.click(screen.getByText(channel.skipped.replace("{count}", "1")));
    expect(screen.getByText(/TEST-BAD/).textContent).toContain(
      ru.mMarketSettings.issues.SUSPICIOUS_PRICE,
    );
    expect(screen.queryByText(channel.confirm)).toBeNull();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });

  it("identifies failed SKUs and blocks both modes when a prior branch is missing", () => {
    mock.omitted = 1;
    mount();
    expect(screen.getByText(channel.omitted.replace("{count}", "1"))).toBeTruthy();
    fireEvent.click(screen.getByText(channel.skipped.replace("{count}", "1")));
    const issue = screen.getByText(/TEST-BAD/);
    expect(issue.textContent).toContain(ru.mMarketSettings.issues.MISSING_PRICE);
    expect(screen.queryByText(channel.confirm)).toBeNull();
    expect(screen.queryByText(seller.first)).toBeNull();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.partial).not.toHaveBeenCalled();
  });
});
