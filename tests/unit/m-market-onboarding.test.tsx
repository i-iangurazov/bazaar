// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogReview } from "@/app/(app)/operations/integrations/m-market/catalog-review";
import ru from "../../messages/ru.json";

const mock = vi.hoisted(() => ({
  send: vi.fn(),
  partial: vi.fn(),
  refetch: vi.fn(),
  compare: vi.fn(),
  reset: vi.fn(),
  cooldown: false,
  omitted: 0,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/trpc", () => {
  const review = (checked: boolean) => ({
    fingerprint: "a".repeat(64),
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
    branches: [
      { name: "Магазин А", branchId: "017" },
      { name: "Магазин Б", branchId: "018" },
    ],
    canExport: checked,
    canExportReady: checked,
    failedProducts: mock.omitted
      ? [{ productId: "bad", sku: "TEST-BAD", name: "Без цены", issues: ["MISSING_PRICE"] }]
      : [],
    omitted: mock.omitted,
    cooldown: { active: mock.cooldown, remainingSeconds: mock.cooldown ? 10 : 0 },
    coverage: {
      status: checked ? "matched" : "required",
      allowEmpty: true,
      omitted: [],
      pairs: [],
      added: 2,
      changed: 0,
      unchanged: 0,
    },
  });
  return {
    trpc: {
      mMarket: {
        preflight: { useQuery: () => ({ data: review(false), refetch: mock.refetch }) },
        compareSeller: {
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
    mock.cooldown = false;
    mock.omitted = 0;
    mock.send.mockResolvedValue({ job: { status: "QUEUED" } });
  });
  afterEach(cleanup);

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

  it("refreshes the preview after a cooldown without reusing a confirmation", () => {
    mock.cooldown = true;
    mount();
    fireEvent.click(screen.getByRole("button", { name: channel.retry }));
    expect(mock.refetch).toHaveBeenCalledOnce();
    expect(mock.reset).toHaveBeenCalledOnce();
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
