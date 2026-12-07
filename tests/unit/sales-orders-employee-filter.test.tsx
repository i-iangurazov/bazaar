// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SalesOrdersPage from "@/app/(app)/sales/orders/page";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "@/server/trpc/routers/_app";

vi.mock("next/navigation", () => ({
  usePathname: () => "/sales/orders",
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: "MANAGER" } }, status: "authenticated" }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (namespace: string) => Object.assign(
    (key: string) => `${namespace}.${key}`,
    { has: () => true },
  ),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const openEmployeeFilter = () => fireEvent.keyDown(
  screen.getByRole("combobox", { name: "salesOrders.employeeFilter" }),
  { key: "ArrowDown" },
);

const employees = [{ id: "employee-1", name: "Ada Employee", isActive: true }];
const renderOrders = (readEmployees = vi.fn(async () => employees)) => {
  const rpc = vi.fn(async (path: string, input: unknown) => {
    if (path === "stores.list") return [{ id: "store-1", name: "First store" }];
    if (path === "salesOrders.list") return { items: [], total: 0 };
    if (path === "salesOrders.employeeOptions") return readEmployees();
    throw new Error(`Unexpected request: ${path} ${JSON.stringify(input)}`);
  });
  const link: TRPCLink<AppRouter> = () => ({ op }) => observable((observer) => {
    void rpc(op.path, op.input).then((data) => {
      observer.next({ result: { data } });
      observer.complete();
    }).catch((error) => observer.error(TRPCClientError.from(error)));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = trpc.createClient({ links: [link], transformer: superjson });
  render(
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <SalesOrdersPage />
      </QueryClientProvider>
    </trpc.Provider>,
  );
  return { queryClient, rpc, readEmployees };
};

beforeEach(() => {
  window.history.replaceState(null, "", "/sales/orders");
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Sales Orders employee filter", () => {
  it("loads the order list without employee options and requests them when the menu opens", async () => {
    const { queryClient, rpc, readEmployees } = renderOrders();
    await screen.findByText("salesOrders.noActiveOrders");
    expect(rpc).toHaveBeenCalledWith("salesOrders.list", expect.any(Object));
    expect(readEmployees).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "common.filters" }));
    expect(readEmployees).not.toHaveBeenCalled();
    openEmployeeFilter();
    expect(await screen.findByRole("option", { name: "Ada Employee" })).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("salesOrders.employeeOptions", { storeId: undefined });
    expect(readEmployees).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });

  it("resolves the employee name for a linked filter and leaves a retry on failure", async () => {
    window.history.replaceState(null, "", "/sales/orders?storeId=store-1&employeeId=employee-1");
    const readEmployees = vi.fn(async () => employees).mockRejectedValueOnce(new Error("unknown"));
    const { queryClient, rpc } = renderOrders(readEmployees);
    await screen.findByText("salesOrders.noActiveOrders");
    expect(rpc).toHaveBeenCalledWith("salesOrders.list", expect.objectContaining({
      employeeId: "employee-1",
      storeId: "store-1",
    }));
    expect(rpc).toHaveBeenCalledWith("salesOrders.employeeOptions", { storeId: "store-1" });

    fireEvent.click(screen.getByRole("button", { name: /workspace.moreFiltersWithCount/ }));
    openEmployeeFilter();
    fireEvent.click(await screen.findByRole("option", { name: "common.tryAgain" }));
    await waitFor(() => expect(readEmployees).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("salesOrders.employeeFilter: Ada Employee")).toBeTruthy();
    expect(window.location.search).toBe("?storeId=store-1&employeeId=employee-1");
    queryClient.clear();
  });
});
