// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { TRPCLink } from "@trpc/client";
import { getQueryKey } from "@trpc/react-query";
import { observable } from "@trpc/server/observable";
import { NextIntlClientProvider } from "next-intl";
import superjson from "superjson";
import { afterEach, describe, expect, it, vi } from "vitest";

import messages from "../../messages/en.json";
import PosSellPage from "@/app/(app)/pos/sell/page";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createAppQueryClient } from "@/lib/query-client";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "@/server/trpc/routers/_app";

vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn() };
  const searchParams = new URLSearchParams("registerId=register-a");
  return {
    usePathname: () => "/pos/sell",
    useRouter: () => router,
    useSearchParams: () => searchParams,
  };
});

vi.mock("next-auth/react", () => {
  const user = { id: "cashier-a", organizationId: "org-a", role: "CASHIER", name: "Cashier A" };
  return { useSession: () => ({ data: { user }, status: "authenticated" }) };
});

vi.mock("@/lib/useSse", () => ({ useSse: () => false }));

const store = { id: "store-a", name: "Fixture Store", currencyCode: "KGS" };
const shift = {
  id: "shift-a",
  openedAt: new Date("2026-12-07T06:00:00Z"),
  openedBy: { id: "cashier-a", name: "Cashier A" },
  store,
};
const register = {
  id: "register-a",
  name: "Fixture Register",
  code: "FIX",
  isActive: true,
  store,
  openShift: shift,
};
type Register = Omit<typeof register, "openShift"> & { openShift: typeof shift | null };
const draft = {
  id: "receipt-a",
  shiftId: shift.id,
  number: "POS-1",
  status: "DRAFT",
  saleChannel: "IN_STORE",
  notes: "Saved comment",
};
const receipt = {
  ...draft,
  store,
  priceMode: "RETAIL",
  discountKgs: 0,
  totalKgs: 200,
  lines: [{
    id: "line-a",
    productId: "product-a",
    product: { id: "product-a", name: "Saved fixture item" },
    qty: 2,
    unitPriceKgs: 100,
    lineTotalKgs: 200,
  }],
};

const renderCheckout = (phone: boolean, deferRegisters = false) => {
  // Control both response orders without using elapsed time.
  let returnRegisters!: (value: Register[]) => void;
  const registerResponse = new Promise<Register[]>((resolve) => {
    returnRegisters = resolve;
  });
  let confirmShift!: (value: typeof shift) => void;
  const shiftResponse = new Promise<typeof shift>((resolve) => { confirmShift = resolve; });
  let shiftLookup: Promise<typeof shift> | typeof shift | null = shiftResponse;
  let returnReceipt!: (value: typeof receipt) => void;
  const receiptResponse = new Promise<typeof receipt>((resolve) => { returnReceipt = resolve; });
  let currentDraft: typeof draft | null = draft;
  const request = vi.fn((path: string, _input: unknown): unknown => {
    switch (path) {
      case "pos.registers.list": return deferRegisters ? registerResponse : [register];
      case "pos.shifts.currentHeader": return shiftLookup;
      case "pos.sales.activeDraft": return currentDraft;
      case "pos.sales.get": return receiptResponse;
      case "products.list": return { items: [], total: 0, page: 1, pageSize: 40 };
      case "productCategories.list": return [];
      case "posTools.options": return { priceTypesEnabled: false, canTransfer: false };
      case "stores.hardware":
      case "loyalty.posStatus": return null;
      default: throw new Error(`Unexpected POS request: ${path}`);
    }
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)" && phone,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const queryClient = createAppQueryClient();
  const link: TRPCLink<AppRouter> = () => ({ op }) =>
    observable((observer) => {
      void Promise.resolve().then(async () => {
        const data = await request(op.path, op.input);
        observer.next({ result: { data } });
        observer.complete();
      }).catch((error) => observer.error(error));
    });
  const client = trpc.createClient({ links: [link], transformer: superjson });
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Bishkek" messages={messages}>
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ToastProvider>
              <PosSellPage />
            </ToastProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </trpc.Provider>
    </NextIntlClientProvider>,
  );
  return {
    request,
    returnRegisters: (registers: Register[] = [register], latestShift?: typeof shift | null) =>
      act(async () => {
        if (latestShift !== undefined) shiftLookup = latestShift;
        returnRegisters(registers);
      }),
    confirmShift: (shiftId: string) => act(async () => {
      if (shiftId !== shift.id) currentDraft = null;
      confirmShift({ ...shift, id: shiftId });
    }),
    returnReceipt: () => act(async () => returnReceipt(receipt)),
    cachedReceipt: () => queryClient.getQueryData(
      getQueryKey(trpc.pos.sales.get, { saleId: receipt.id }, "query"),
    ),
    receiptReads: () => request.mock.calls.filter(([path]) => path === "pos.sales.get"),
  };
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("saved POS receipt on checkout startup", () => {
  it("starts one shift read for the authenticated URL while register selection is pending", async () => {
    const checkout = renderCheckout(false, true);
    const shiftReads = () => checkout.request.mock.calls.filter(
      ([path]) => path === "pos.shifts.currentHeader",
    );
    await waitFor(() => expect(shiftReads()).toEqual([
      ["pos.shifts.currentHeader", { registerId: register.id }],
    ]));
    await checkout.confirmShift(shift.id);
    expect(checkout.request.mock.calls.map(([path]) => path).sort()).toEqual([
      "pos.registers.list",
      "pos.shifts.currentHeader",
    ]);
    expect(screen.queryByText("Saved fixture item")).toBeNull();

    await checkout.returnRegisters();
    await waitFor(() => expect(checkout.receiptReads()).toHaveLength(1));
    await checkout.returnReceipt();
    expect(await screen.findAllByText("Saved fixture item")).not.toHaveLength(0);
    expect(shiftReads()).toHaveLength(1);
  });

  it("ignores the early shift result when the register list rejects the URL", async () => {
    const checkout = renderCheckout(true, true);
    await waitFor(() => expect(checkout.request).toHaveBeenCalledWith(
      "pos.shifts.currentHeader",
      { registerId: register.id },
    ));
    await checkout.confirmShift(shift.id);
    await checkout.returnRegisters([]);
    await screen.findByText(messages.pos.entry.registerUnavailable);
    expect(checkout.request.mock.calls.map(([path]) => path).sort()).toEqual([
      "pos.registers.list",
      "pos.shifts.currentHeader",
    ]);
  });

  it("rechecks the early shift if the newer register list reports that it closed", async () => {
    const checkout = renderCheckout(true, true);
    const shiftReads = () => checkout.request.mock.calls.filter(
      ([path]) => path === "pos.shifts.currentHeader",
    );
    await waitFor(() => expect(shiftReads()).toHaveLength(1));
    await checkout.confirmShift(shift.id);
    vi.setSystemTime(new Date(Date.now() + 1000));
    await checkout.returnRegisters([{ ...register, openShift: null }], null);
    await waitFor(() => expect(shiftReads()).toHaveLength(2));
    expect(checkout.request.mock.calls.map(([path]) => path).sort()).toEqual([
      "pos.registers.list",
      "pos.shifts.currentHeader",
      "pos.shifts.currentHeader",
    ]);
  });

  it.each([
    { viewport: "desktop", phone: false, receiptFirst: false },
    { viewport: "mobile", phone: true, receiptFirst: true },
  ])("reuses the saved receipt request on $viewport", async ({ phone, receiptFirst }) => {
    const checkout = renderCheckout(phone);
    await waitFor(() => expect(checkout.receiptReads()).toEqual([
      ["pos.sales.get", { saleId: draft.id }],
    ]));
    if (receiptFirst) {
      await checkout.returnReceipt();
      expect(checkout.cachedReceipt()).toEqual(receipt);
    }
    expect(screen.queryByText("Saved fixture item")).toBeNull();
    await checkout.confirmShift(shift.id);
    if (!receiptFirst) await checkout.returnReceipt();
    expect(await screen.findAllByText("Saved fixture item")).not.toHaveLength(0);
    expect(checkout.receiptReads()).toHaveLength(1);
  });

  it("keeps a receipt from a different shift out of checkout", async () => {
    const checkout = renderCheckout(true);
    await waitFor(() => expect(checkout.receiptReads()).toHaveLength(1));
    await checkout.returnReceipt();
    await checkout.confirmShift("shift-b");
    await waitFor(() => expect(checkout.request.mock.calls.filter(
      ([path]) => path === "pos.sales.activeDraft",
    )).toHaveLength(2));
    expect(screen.queryByText("Saved fixture item")).toBeNull();
  });
});
