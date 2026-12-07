// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalPhotoSearch } from "@/components/products/global-photo-search";
import { ToastProvider } from "@/components/ui/toast";
import messages from "../../messages/en.json";

const boundary = vi.hoisted(() => ({ query: vi.fn(), retry: vi.fn() }));
vi.mock("@/lib/trpc", () => ({ trpc: { stores: { list: { useQuery: boundary.query } } } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);
const mount = () => render(<NextIntlClientProvider locale="en" messages={messages}>
  <ToastProvider>
    <GlobalPhotoSearch identityKey="org:user" canViewProducts={false} />
  </ToastProvider>
</NextIntlClientProvider>);

it("loads stores and opens the shared dialog only after pressing the named icon", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  boundary.query.mockReturnValue({ data: [{ id: "s1", name: "First" }, { id: "s2", name: "Second" }], isLoading: false });
  const view = mount();
  const button = view.getByRole("button", { name: "Search by photo" });
  expect(button.textContent).toBe("");
  expect(boundary.query).toHaveBeenLastCalledWith(undefined, { enabled: false, staleTime: 60_000 });
  expect(view.queryByRole("dialog")).toBeNull();
  fireEvent.click(button);
  expect(await view.findByRole("dialog")).toBeTruthy();
  expect(boundary.query).toHaveBeenLastCalledWith(undefined, { enabled: true, staleTime: 60_000 });
  expect(view.getByRole("combobox").textContent).toBe(messages.common.selectStore);
  expect(fetch).not.toHaveBeenCalled();
  expect((view.getByRole("button", { name: messages.productPhotoSearch.upload }) as HTMLButtonElement).disabled).toBe(true);
  vi.unstubAllGlobals();
});

it("keeps the entry usable during store-list failure and offers retry inside the dialog", async () => {
  boundary.query.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: boundary.retry });
  const view = mount(); fireEvent.click(view.getByRole("button", { name: "Search by photo" }));
  expect(await view.findByRole("alert")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(boundary.retry).toHaveBeenCalledOnce();
});
