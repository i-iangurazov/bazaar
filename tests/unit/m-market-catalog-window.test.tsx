// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { MMarketCatalogPreparation } from "@/app/(app)/operations/integrations/m-market/catalog-preparation";
import { DraftPreview } from "@/app/(app)/operations/integrations/m-market/draft-preview";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CatalogPageInput } from "@/lib/mMarketCatalogPage";
import type { WorkspaceSelection } from "@/lib/mMarketWorkspacePage";
import ru from "../../messages/ru.json";

const mock = vi.hoisted(() => ({
  query: vi.fn(),
  resolve: vi.fn(),
  refresh: vi.fn(),
  refetch: vi.fn(),
  update: vi.fn(),
  workspace: vi.fn(),
  state: "" as string,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/app/(app)/operations/integrations/m-market/catalog-drafts", () => ({
  CatalogDrafts: ({ selection, back }: { selection: WorkspaceSelection; back: () => void }) => {
    mock.workspace(selection);
    return <button onClick={back}>Back</button>;
  },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    mMarket: {
      updateProducts: { useMutation: () => ({ mutate: mock.update, mutateAsync: mock.update }) },
      previewPhotos: { useMutation: () => ({}) },
      drafts: {
        catalogPage: { useQuery: mock.query },
        catalogSelection: { useMutation: () => ({ mutateAsync: mock.resolve }) },
        catalogRefresh: { useMutation: () => ({ mutate: mock.refresh }) },
        photoJob: { useQuery: () => ({ data: null, isSuccess: true }) },
        cancelPhotoJob: { useMutation: () => ({}) },
        local: {
          status: { useQuery: () => ({ data: null, isSuccess: true }) },
          cancel: { useMutation: () => ({}) },
          retry: { useMutation: () => ({}) },
          failures: { useQuery: () => ({}) },
        },
        create: { useMutation: () => ({}) },
      },
    },
  },
}));
const store = { id: "store", name: "Пункт выдачи", count: 21, passed: 21, branchId: "001" };
const sku = (page: number) => "SKU-" + page;
beforeEach(() => {
  vi.clearAllMocks();
  mock.state = "";
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  onTestFinished(() => {
    HTMLElement.prototype.scrollIntoView = scroll;
  });
  mock.query.mockImplementation(({ page, storeId }: CatalogPageInput) => ({
    refetch: mock.refetch,
    data: {
      rows: [
        {
          productId: "product-" + page,
          sku: sku(page),
          name: "Образец " + page,
          storeIds: ["store"],
          selectedStores: [],
          exportedStores: [],
          branchOffers: [{ storeId: "store", quantity: 2 }],
          unavailable: [],
          image: null,
          reasons: [],
          price: 125,
        },
      ],
      snapshotId: "generation",
      projectionStatus: mock.state ? { state: mock.state, processed: 3, total: 21 } : undefined,
      snapshotAt: "2026-12-10T06:23:11Z",
      snapshotCompletedAt: "2026-12-10T06:25:23Z",
      activeStore: storeId,
      stores: [store],
      issues: [],
      reasonCounts: {},
      categories: [],
      unavailableCount: 0,
      unavailableSelections: [],
      searchedCount: 21,
      readyCount: 21,
      total: 21,
      selectedTotal: 0,
      includedCount: 0,
      scope: { products: 21, pairs: 21, available: 21, toAdd: 21, storeCount: 1 },
    },
  }));
});
afterEach(cleanup);

it("debounces search and prepares all matches, then restores the same page without sending inclusion updates", async () => {
  mock.resolve.mockImplementation(async ({ filters }) => ({
    scope: { snapshotId: "generation", selectionId: "exact", count: 21, filters },
  }));
  render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <TooltipProvider>
        <MMarketCatalogPreparation
          busy={false}
          connected
          allowReview
          configure={vi.fn()}
          exported={vi.fn()}
        />
      </TooltipProvider>
    </NextIntlClientProvider>,
  );
  const input = screen.getByLabelText(ru.mMarketPreparation.search);
  const prepare = screen.getByRole<HTMLButtonElement>("button", {
    name: ru.mMarketDrafts.channel.prepare.replace("{count}", "21"),
  });
  fireEvent.change(input, { target: { value: "SKU" } });
  expect(prepare.disabled).toBe(true);
  fireEvent.click(prepare);
  expect(mock.resolve).not.toHaveBeenCalled();
  await waitFor(() => expect(prepare.disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: ru.common.pagination.next }));
  expect(screen.getAllByText(/^SKU-2\s/).length).toBeGreaterThan(0);
  fireEvent.click(prepare);
  fireEvent.click(await screen.findByText("Back"));
  expect(mock.resolve).toHaveBeenCalledOnce();
  expect(mock.workspace).toHaveBeenCalledWith({
    snapshotId: "generation",
    selectionId: "exact",
    count: 21,
    filter: expect.objectContaining({ status: "all", search: "SKU" }),
  });
  expect(screen.getAllByText(/^SKU-2\s/).length).toBeGreaterThan(0);
  expect(screen.getByDisplayValue("SKU")).toBeTruthy();
  expect(mock.refresh).toHaveBeenCalledOnce();
  expect(mock.update).not.toHaveBeenCalled();
});
it("returns from a projected workspace without requesting a full catalog rebuild", async () => {
  mock.state = "READY";
  mock.resolve.mockImplementation(async ({ filters }) => ({
    scope: { snapshotId: "generation", selectionId: "exact", projection: true, count: 21, filters },
  }));
  render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <TooltipProvider>
        <MMarketCatalogPreparation
          busy={false}
          connected
          allowReview
          configure={vi.fn()}
          exported={vi.fn()}
        />
      </TooltipProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: ru.common.pagination.next }));
  fireEvent.click(
    screen.getByRole("button", {
      name: ru.mMarketDrafts.channel.prepare.replace("{count}", "21"),
    }),
  );
  fireEvent.click(await screen.findByText("Back"));
  expect(mock.refetch).toHaveBeenCalledOnce();
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(screen.getAllByText(/^SKU-2\s/).length).toBeGreaterThan(0);
});
it("uses the full branch count and reads only available listings for the pinned preview page", () => {
  render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <DraftPreview open snapshotId="generation" edit={vi.fn()} close={vi.fn()} />
    </NextIntlClientProvider>,
  );
  expect(screen.getAllByText("/ 21").length).toBe(2);
  fireEvent.click(screen.getByText(store.name));
  fireEvent.click(screen.getByRole("button", { name: ru.common.pagination.next }));
  expect(mock.query).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 2,
      pageSize: 10,
      storeId: store.id,
      availableOnly: true,
      snapshotId: "generation",
    }),
    expect.objectContaining({ enabled: true }),
  );
  expect(mock.resolve).not.toHaveBeenCalled();
});

it("keeps live data and pagination usable while hiding unverified readiness and selection totals", async () => {
  mock.state = "BUILDING";
  const component = () => (
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <TooltipProvider>
        <MMarketCatalogPreparation
          busy={false}
          connected
          allowReview
          configure={vi.fn()}
          exported={vi.fn()}
        />
      </TooltipProvider>
    </NextIntlClientProvider>
  );
  const { rerender } = render(component());
  const c = ru.mMarketDrafts.channel;
  const poll = mock.query.mock.calls.at(-1)?.[1].refetchInterval;
  expect(poll({ projectionStatus: { state: "BUILDING" } }, { state: { status: "success" } })).toBe(
    1000,
  );
  expect(poll({ projectionStatus: { state: "READY" } }, { state: { status: "success" } })).toBe(
    false,
  );
  expect(screen.getByText(c.calculating)).toBeTruthy();
  expect(screen.getByText("3 / 21")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: c.preparePending }).disabled).toBe(
    true,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: c.ready }).disabled).toBe(true);
  expect(screen.queryByText(ru.mMarketPreparation.readyRow)).toBeNull();
  expect(screen.getByRole("combobox", { name: c.reason }).hasAttribute("disabled")).toBe(true);
  expect(
    screen.getByRole("combobox", { name: ru.mMarketPreparation.category }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByLabelText(ru.mMarketPreparation.search).hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: ru.common.pagination.next }));
  expect(screen.getAllByText(/^SKU-2\s/).length).toBeGreaterThan(0);
  mock.state = "REFRESHING";
  rerender(component());
  expect(screen.getByText(c.refreshing)).toBeTruthy();
  expect(screen.getByText(/12:23/)).toBeTruthy();
  expect(screen.getAllByText(ru.mMarketPreparation.readyRow).length).toBeGreaterThan(0);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: /Выбрать готовые позиции/ }).disabled,
  ).toBe(true);
  mock.state = "READY";
  rerender(component());
  expect(screen.getAllByText(/^SKU-2\s/).length).toBeGreaterThan(0);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: c.prepare.replace("{count}", "21") })
      .disabled,
  ).toBe(false);
  mock.state = "FAILED";
  rerender(component());
  fireEvent.click(screen.getByRole("button", { name: c.retry }));
  expect(mock.refresh).toHaveBeenCalledOnce();
  expect(mock.resolve).not.toHaveBeenCalled();
  expect(mock.update).not.toHaveBeenCalled();
});
