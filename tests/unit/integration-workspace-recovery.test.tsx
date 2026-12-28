// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "ADMIN",
  failed: "",
  emptyStores: false,
  existingToken: false,
  hasBranch:true,
  retries: [] as string[],
  queries: [] as Array<{ path: string; enabled: boolean }>,
  mutate: vi.fn(),
  resetMutation: vi.fn(),
  stores: [{ id: "assigned-store", name: "Assigned store", code: "QA" }],
  catalogStores: [
    {
      storeId: "assigned-store",
      storeName: "Assigned store",
      status: "NOT_CONFIGURED",
      activeKeyCount: 0,
    },
  ],
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("storeId=assigned-store"),
  usePathname: () => "/operations/integrations",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "viewer", role: state.role, organizationId: "org" } },
    status: "authenticated",
  }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "ru",
  useTranslations: (ns: string) =>
    Object.assign((key: string) => ns + "." + key, { has: () => true }),
}));
vi.mock("@/components/page-header", () => ({
  PageHeader: ({ title, action }: { title: string; action?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {action}
    </header>
  ),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/trpc", async () => {
  const { getPlanCatalogEntry } = await import("@/server/billing/planCatalog");
  const legacyPlan = getPlanCatalogEntry("ENTERPRISE", "2026-10");
  const mMarketStores = state.stores.map((store) => ({
    storeId: store.id,
    storeName: store.name,
    storeCode: store.code,
    mmarketBranchId: "",
  }));
  const mappedStores = mMarketStores.map((store)=>({...store,mmarketBranchId:"qa"}));
  const noMMarketStores: typeof mMarketStores = [];
  const paths = [
    "attributes.list",
    "billing.features",
    "bakaiStore.apiSyncNow",
    "bakaiStore.apiSyncReadyNow",
    "bakaiStore.exportNow",
    "bakaiStore.exportReadyNow",
    "bakaiStore.jobs",
    "bakaiStore.overview",
    "bakaiStore.preflight",
    "bakaiStore.products",
    "bakaiStore.revealToken",
    "bakaiStore.saveBranchMappings",
    "bakaiStore.saveMappings",
    "bakaiStore.saveSettings",
    "bakaiStore.settings",
    "bakaiStore.startDescriptionGenerationJob",
    "bakaiStore.testConnection",
    "bakaiStore.updateProducts",
    "bazaarApi.apiKeys",
    "bazaarApi.createApiKey",
    "bazaarApi.listStores",
    "bazaarApi.revokeApiKey",
    "bazaarCatalog.getSettings",
    "bazaarCatalog.listStores",
    "bazaarCatalog.products",
    "bazaarCatalog.updateProducts",
    "bazaarCatalog.upsert",
    "emailMarketing.archiveCampaign",
    "emailMarketing.archiveSender",
    "emailMarketing.automations",
    "emailMarketing.cancelQueuedRecipients",
    "emailMarketing.checkSenderDomain",
    "emailMarketing.createSender",
    "emailMarketing.customers",
    "emailMarketing.deleteCampaignDraft",
    "emailMarketing.detail",
    "emailMarketing.duplicateCampaign",
    "emailMarketing.exportFailedRecipients",
    "emailMarketing.history",
    "emailMarketing.logoGallery",
    "emailMarketing.overview",
    "emailMarketing.preview",
    "emailMarketing.products",
    "emailMarketing.reconcileCampaign",
    "emailMarketing.resumeCampaign",
    "emailMarketing.retryTransientFailures",
    "emailMarketing.saveDraft",
    "emailMarketing.sendCampaign",
    "emailMarketing.sendTest",
    "emailMarketing.senders",
    "emailMarketing.testAutomation",
    "emailMarketing.updateAutomation",
    "mMarket.exportNow",
    "mMarket.exportReadyNow",
    "mMarket.jobs",
    "mMarket.overview",
    "mMarket.preflight",
    "mMarket.previewPhotos",
    "mMarket.drafts.catalogPage",
    "mMarket.drafts.catalogRefresh",
    "mMarket.drafts.local.status",
    "mMarket.drafts.local.start",
    "mMarket.drafts.local.cancel",
    "mMarket.drafts.local.retry",
    "mMarket.drafts.local.failures",
    "mMarket.saveBranchMappings",
    "mMarket.saveConnection",
    "mMarket.settings",
    "mMarket.updateProducts",
    "mMarket.validateLocal",
    "oMarket.exportNow",
    "oMarket.exportReadyNow",
    "oMarket.fullSyncNow",
    "oMarket.jobs",
    "oMarket.overview",
    "oMarket.preflight",
    "oMarket.products",
    "oMarket.revealToken",
    "oMarket.saveCategoryMappings",
    "oMarket.saveSettings",
    "oMarket.saveStoreMappings",
    "oMarket.settings",
    "oMarket.startDescriptionGenerationJob",
    "oMarket.syncStockPriceNow",
    "oMarket.testConnection",
    "oMarket.updateProducts",
    "productImageStudio.create",
    "productImageStudio.job",
    "productImageStudio.jobs",
    "productImageStudio.overview",
    "productImageStudio.retry",
    "productImageStudio.saveToProduct",
    "products.create",
    "products.descriptionGenerationAvailability",
    "products.descriptionGenerationJob",
    "products.retryDescriptionGenerationJobFailed",
    "products.searchQuick",
    "products.suggestSku",
    "stores.list",
    "units.list",
  ];
  const tree: Record<string, Record<string, unknown>> = {};
  for (const path of paths) {
    const [router, key, nested] = path.split(".");
    const procedure = nested ?? key;
    const root = (tree[router] ??= {});
    const parent = nested ? ((root[key] ??= {}) as Record<string, unknown>) : root;
    parent[procedure] = {
      useQuery: (_input?: unknown, options?: { enabled?: boolean }) => {
        const enabled = options?.enabled !== false;
        state.queries.push({ path, enabled });
        const error =
          state.failed === path
            ? { message: "serviceUnavailable", data: { code: "INTERNAL_SERVER_ERROR" } }
            : null;
        let data: unknown;
        if (path === "billing.features")
          data = {
            billingCatalogVersion: "2026-10",
            lifetimeAccess: false,
            selectedMarketplaceChannel: null,
            access: { hasAccess: true },
            featureFlags: legacyPlan.features,
            limits: legacyPlan.limits,
            usageLimits: legacyPlan.usageLimits,
          };
        if (path === "stores.list") data = state.emptyStores ? [] : state.stores;
        if (path === "mMarket.settings")
          data = {
            canConfigure: state.role === "ADMIN",
            endpoints:{DEV:"https://sandbox.example.invalid"},
            integration: { environment: "DEV", hasToken: state.existingToken, configured: state.existingToken },
            stores: state.emptyStores ? noMMarketStores : state.hasBranch ? mappedStores : mMarketStores,
            cooldown: { active: false, remainingSeconds: 0, nextAllowedAt: null },
          };
        if (["bazaarApi.listStores", "bazaarCatalog.listStores"].includes(path))
          data = state.emptyStores ? [] : state.catalogStores;
        if (
          [
            "attributes.list",
            "bazaarApi.apiKeys",
            "productImageStudio.jobs",
            "emailMarketing.history",
            "emailMarketing.logoGallery",
            "emailMarketing.automations",
            "units.list",
          ].includes(path)
        )
          data = [];
        if (path === "productImageStudio.overview")
          data = {
            configured: false,
            status: "NOT_CONFIGURED",
            totalJobs: 0,
            succeededJobs: 0,
            failedJobs: 0,
          };
        if (path === "products.searchQuick") data = [];
        return {
          data: error ? undefined : data,
          error,
          isError: Boolean(error),
          isLoading: !error && data === undefined,
          isFetching: enabled && !error && data === undefined,
          refetch: () => {
            state.retries.push(path);
            return Promise.resolve({ data, error: null });
          },
        };
      },
      useMutation: () => ({
        mutate: state.mutate,
        mutateAsync: state.mutate,
        reset: state.resetMutation,
        isLoading: false,
      }),
      invalidate: vi.fn(),
      getData: vi.fn(),
    };
  }
  return { trpc: { ...tree, useUtils: () => tree } };
});

import Hub from "@/app/(app)/operations/integrations/page";
import Api from "@/app/(app)/operations/integrations/bazaar-api/page";
import Catalog from "@/app/(app)/operations/integrations/bazaar-catalog/page";
import Bakai from "@/app/(app)/operations/integrations/bakai-store/page";
import MMarket from "@/app/(app)/operations/integrations/m-market/page";
import OMarket from "@/app/(app)/operations/integrations/o-market/page";
import Studio from "@/app/(app)/operations/integrations/product-image-studio/page";
import { EmailMarketingWorkspace as Email } from "@/app/(app)/operations/integrations/email-marketing/workspace";

it("keeps the saved MMarket token out of browser autofill unless replacement is requested", () => {
  state.existingToken = true;
  state.hasBranch=false;
  render(<MMarket />);
  fireEvent.click(screen.getByRole("tab", { name: "mMarketDrafts.channel.connection" }));
  const tokenInput = () => screen.queryByPlaceholderText("mMarketSettings.connection.replaceToken");
  expect(tokenInput()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "mMarketSettings.connection.editSavedToken" }));
  expect(tokenInput()?.getAttribute("autocomplete")).toBe("new-password");
  const token = screen.getByLabelText("mMarketSettings.connection.token") as HTMLInputElement;
  expect(token.value).toBe("");
  const show = screen.getByRole<HTMLButtonElement>("button", {name:"mMarketSettings.connection.showToken"});
  expect(show.disabled).toBe(true);
  fireEvent.change(token,{target:{value:"test-entry"}});
  fireEvent.click(show);
  expect(token.type).toBe("text");
  expect(token.value).toBe("test-entry");
  expect(state.queries.some((q)=>q.path==="mMarket.revealToken")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
  expect(tokenInput()).toBeNull();
  expect(state.mutate).not.toHaveBeenCalled();
});

it("shows registration for a new seller without contacting the provider",()=>{
  state.hasBranch=false;
  render(<MMarket/>);
  expect(screen.getByRole("link",{name:/mMarketDrafts.branches.register/}).getAttribute("href"))
    .toBe("https://crm.m-market.kg/register");
  expect(screen.getByLabelText("mMarketSettings.connection.token").getAttribute("autocomplete")).toBe("new-password");
  expect(state.mutate).not.toHaveBeenCalled();
});

it("hides token editing and branch changes from a store-scoped manager",()=>{
  state.role="MANAGER";
  state.existingToken=true;
  render(<MMarket/>);
  fireEvent.click(screen.getByRole("tab",{name:"mMarketDrafts.channel.connection"}));
  expect(screen.queryByRole("button",{name:"mMarketSettings.connection.editSavedToken"})).toBeNull();
  const branch = screen.getByRole<HTMLInputElement>("textbox", { name: "mMarketDrafts.branches.id" });
  expect(branch.disabled).toBe(true);
  expect(branch.value).toBe("qa");
  expect(screen.queryByRole("button", { name: "mMarketSettings.branches.save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "mMarketDrafts.branches.continue" })).toBeNull();
  expect(screen.getByRole("button", { name: "mMarketSettings.branches.openCatalog" })).toBeTruthy();
  expect(state.mutate).not.toHaveBeenCalled();
});

it("loads the MMarket preparation on demand and retries it without writing or exporting", () => {
  state.hasBranch=false;
  state.failed = "mMarket.drafts.catalogPage";
  render(<MMarket />);
  const read = () => state.queries.some((entry) => entry.path === state.failed && entry.enabled);
  expect(read()).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "mMarketDrafts.channel.catalog" }));
  expect(read()).toBe(true);
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "common.tryAgain" }));
  expect(state.retries).toEqual(["mMarket.drafts.catalogPage"]);
  expect(state.mutate).not.toHaveBeenCalled();
});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  state.role = "ADMIN";
  state.failed = "";
  state.emptyStores = false;
  state.existingToken = false;
  state.hasBranch=true;
  state.retries = [];
  state.queries = [];
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      matches: true,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

const retryCases = [
  ["API stores", Api, "bazaarApi.listStores"],
  ["API keys", Api, "bazaarApi.apiKeys"],
  ["catalog stores", Catalog, "bazaarCatalog.listStores"],
  ["catalog settings", Catalog, "bazaarCatalog.getSettings"],
  ["Bakai settings", Bakai, "bakaiStore.settings"],
  ["M-market settings", MMarket, "mMarket.settings"],
  ["O-market settings", OMarket, "oMarket.settings"],
  ["Bakai products", Bakai, "bakaiStore.products"],
  ["Bakai jobs", Bakai, "bakaiStore.jobs"],
  ["M-market products", MMarket, "mMarket.drafts.catalogPage"],
  ["M-market jobs", MMarket, "mMarket.jobs"],
  ["O-market products", OMarket, "oMarket.products"],
  ["O-market jobs", OMarket, "oMarket.jobs"],
  ["O-market validation", OMarket, "oMarket.preflight"],
  ["studio overview", Studio, "productImageStudio.overview"],
  ["studio jobs", Studio, "productImageStudio.jobs"],
  ["email stores", Email, "stores.list"],
  ["email overview", Email, "emailMarketing.overview"],
  ["email history", Email, "emailMarketing.history"],
  ["email senders", Email, "emailMarketing.senders"],
  ["summary", Hub, "mMarket.overview"],
  ["catalog summary", Hub, "bazaarCatalog.listStores"],
  ["API summary", Hub, "bazaarApi.apiKeys"],
  ["Bakai summary", Hub, "bakaiStore.overview"],
  ["O-market summary", Hub, "oMarket.overview"],
  ["studio summary", Hub, "productImageStudio.overview"],
  ["email summary", Hub, "emailMarketing.overview"],
] as const;
const pages = [
  ["API", Api],
  ["catalog", Catalog],
  ["Bakai", Bakai],
  ["M-market", MMarket],
  ["O-market", OMarket],
  ["studio", Studio],
  ["email", Email],
  ["summary", Hub],
] as const;

describe("integration workspace recovery", () => {
  it.each(retryCases)("recovers %s using only its failed read query", (_name, Page, path) => {
    state.failed = path;
    render(<Page />);
    if (path === "mMarket.jobs")
      fireEvent.click(screen.getByRole("tab", { name: "mMarketDrafts.channel.history" }));
    if (path === "mMarket.drafts.catalogPage")
      fireEvent.click(screen.getByRole("tab", { name: "mMarketDrafts.channel.catalog" }));
    const alerts = screen.getAllByRole("alert");
    expect(alerts.some((alert) => alert.textContent?.includes("errors.serviceUnavailable"))).toBe(
      true,
    );
    fireEvent.click(within(alerts[0]).getByRole("button", { name: "common.tryAgain" }));
    expect(state.retries).toEqual([path]);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("does not describe studio product-search failure as no results", () => {
    state.failed = "products.searchQuick";
    render(<Studio />);
    fireEvent.change(
      screen.getByRole("textbox", { name: "productImageStudioSettings.input.productLabel" }),
      { target: { value: "tea" } },
    );
    expect(screen.queryByText("common.nothingFound")).toBeNull();
    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "common.tryAgain" }),
    );
    expect(state.retries).toEqual(["products.searchQuick"]);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("recovers automation history without starting or sending an automation", () => {
    state.failed = "emailMarketing.automations";
    render(<Email />);
    fireEvent.click(screen.getByRole("tab", { name: "Автоматизации" }));
    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "common.tryAgain" }),
    );
    expect(state.retries).toEqual(["emailMarketing.automations"]);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("does not label an unknown integration summary as not configured", () => {
    render(<Hub />);
    expect(screen.queryByText("integrations.mMarket.status.notConfigured")).toBeNull();
    expect(screen.getAllByText("common.loading").length).toBeGreaterThan(0);
  });

  it("shows announcement tiles with disabled actions and no configuration links", () => {
    render(<Hub />);
    const upcoming = [
      ["integrations.upcoming.yandexGo.title", "/brand/integrations/yandex-go.png"],
      ["integrations.upcoming.yandexDelivery.title", "/brand/integrations/yandex-delivery.png"],
      ["whatsappAi.title", "/brand/integrations/whatsapp.png"],
    ];
    for (const [title, logo] of upcoming) {
      const tile = screen.getByRole("heading", { name: title }).closest(".flex-col") as HTMLElement;
      const { getByText, getByRole, queryByRole } = within(tile);
      expect(getByText("integrations.upcoming.status")).toBeTruthy();
      expect(getByRole<HTMLButtonElement>("button", { name: "integrations.upcoming.connect" }).disabled).toBe(true);
      expect(queryByRole("link")).toBeNull();
      const image = tile.querySelector("img");
      expect(image?.getAttribute("src")).toBe(logo);
      expect(image?.classList.contains("rounded-lg")).toBe(title !== "whatsappAi.title");
    }
  });

  it("uses a distinct icon for each Bazaar integration", () => {
    render(<Hub />);
    const icons = [
      ["integrations.bazaarCatalog.title", "store"],
      ["integrations.bazaarApi.title", "code-xml"],
      ["integrations.emailMarketing.title", "mail"],
      ["integrations.productImageStudio.title", "image-plus"],
    ];
    for (const [title, icon] of icons) {
      const tile = screen.getByRole("heading", { name: title }).closest(".flex-col");
      expect(tile?.querySelector("svg.lucide-" + icon)).toBeTruthy();
    }
  });

  it("offers a store choice instead of endless loading when the catalog has no stores", () => {
    state.emptyStores = true;
    render(<Catalog />);
    expect(screen.queryByText("common.loading")).toBeNull();
    expect(screen.getAllByText("common.selectStore").length).toBeGreaterThan(0);
  });

  it("does not keep the API summary loading when there are genuinely no stores", () => {
    state.emptyStores = true;
    render(<Hub />);
    const card = screen.getByText("integrations.bazaarApi.title").closest(".flex-col");
    expect(card).toBeTruthy();
    expect(within(card as HTMLElement).queryByText("common.loading")).toBeNull();
    expect(within(card as HTMLElement).getByText("integrations.status.notConfigured")).toBeTruthy();
  });

  it.each(pages)("retains manager access to %s", (_name, Page) => {
    state.role = "MANAGER";
    render(<Page />);
    expect(screen.queryByText("errors.forbidden")).toBeNull();
    expect(state.queries.some((query) => query.enabled)).toBe(true);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  for (const role of ["STAFF", "CASHIER"]) {
    it.each(pages)("explains existing server denial for " + role + " in %s", (_name, Page) => {
      state.role = role;
      render(<Page />);
      expect(screen.getByText("errors.forbidden")).toBeTruthy();
      expect(state.queries.every((query) => !query.enabled)).toBe(true);
      expect(state.mutate).not.toHaveBeenCalled();
    });
  }
});
