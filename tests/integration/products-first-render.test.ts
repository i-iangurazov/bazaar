import { encode } from "next-auth/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import { productsMobileEntryCookie, productsMobileEntryParam } from "@/lib/products-mobile-entry";
import {
  defaultProductsTableState,
  productsListPreferencesCookie,
  productsTableStoragePrefix,
  serializeProductsListPreferences,
} from "@/lib/products-table-state";
import { buildScopedStorageKey } from "@/lib/scoped-storage-key";
import type { InitialProducts } from "@/app/(app)/products/products-workspace";
import { resetDatabase, seedBase, shouldRunDbTests } from "../helpers/db";

const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: request.cookies.get(name) }),
    has: (name: string) => request.cookies.has(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/app/(app)/products/products-workspace", () => ({ default: () => null }));

import ProductsPage from "@/app/(app)/products/page";

const describeDb = shouldRunDbTests ? describe : describe.skip;

const initial = async (params: Record<string, string>): Promise<InitialProducts | undefined> => {
  // ProductsPage wraps the async entry in an outer Suspense. Reach the child
  // ProductsEntry element and render it directly, then read the workspace's
  // initialProducts from its props (the workspace is mocked, but its props
  // still carry the server-prepared payload).
  const page = ProductsPage({ searchParams: Promise.resolve(params) });
  const entry = page.props.children;
  const workspace = await entry.type({ searchParams: entry.props.searchParams });
  return workspace.props.initialProducts;
};

describeDb("server-rendered initial products", () => {
  beforeEach(async () => {
    request.cookies.clear();
    await resetDatabase();
  });

  it("prepares only products authorized for current claims and respects URL filters", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const otherOrg = await prisma.organization.create({ data: { name: "Other synthetic retailer" } });
    const otherStore = await prisma.store.create({
      data: { organizationId: otherOrg.id, name: "Other synthetic store", code: "OTHER" },
    });
    expect(await initial({ storeId: f.store.id })).toBeUndefined();
    const token = await encode({
      secret: process.env.NEXTAUTH_SECRET!,
      token: { sub: f.adminUser.id, sessionVersion: f.adminUser.sessionVersion },
    });
    request.cookies.set("next-auth.session-token", token);
    const snapshot = await initial({ storeId: otherStore.id, q: f.product.sku!, sortBy: "name", sortDirection: "asc" });
    expect(snapshot?.scope).toMatchObject({ id: f.adminUser.id, organizationId: f.org.id, role: "ADMIN" });
    expect(snapshot?.input).toMatchObject({ storeId: otherStore.id, search: f.product.sku, sortKey: "name", sortDirection: "asc" });
    expect(snapshot?.data.stores.map((store) => store.id)).toEqual([f.store.id]);
    expect(snapshot?.data.selectedStoreId).toBe(f.store.id);
    expect(snapshot?.data.list.items.map((item) => item.id)).toEqual([f.product.id]);
    expect((await initial({ storeId: f.store.id, q: "absent-synthetic-sku" }))?.data.list.items).toEqual([]);

    request.cookies.set("impersonation_session", "synthetic-support-session");
    expect(await initial({ storeId: f.store.id })).toBeUndefined();
    request.cookies.delete("impersonation_session");
    await prisma.user.update({ where: { id: f.adminUser.id }, data: { sessionVersion: { increment: 1 } } });
    expect(await initial({ storeId: f.store.id })).toBeUndefined();
  });

  it("uses saved display preferences for a sparse store link only in the matching session scope", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const token = await encode({
      secret: process.env.NEXTAUTH_SECRET!,
      token: { sub: f.adminUser.id, sessionVersion: f.adminUser.sessionVersion },
    });
    request.cookies.set("next-auth.session-token", token);
    const preferences = { sort: { key: "onHandQty", direction: "asc" }, pageSize: 50, viewMode: "grid" } as const;
    const storeId = f.store.id;
    request.cookies.set(productsListPreferencesCookie, serializeProductsListPreferences(
      { id: f.adminUser.id, organizationId: f.org.id }, preferences,
    ));
    const saved = await initial({ storeId });
    expect(saved?.input).toMatchObject({ storeId, sortKey: "onHandQty", sortDirection: "asc", pageSize: 50 });
    expect(new URLSearchParams(saved?.serverSearch).get("view")).toBe("grid");
    expect((await initial({ storeId, sortBy: "name", pageSize: "10" }))?.input)
      .toMatchObject({ storeId, sortKey: "name", pageSize: 10 });

    request.cookies.set(productsListPreferencesCookie, serializeProductsListPreferences(
      { id: f.adminUser.id, organizationId: "other-organization" }, preferences,
    ));
    const otherScope = await initial({ storeId });
    expect(otherScope?.input).toMatchObject({ storeId, sortKey: "updatedAt", sortDirection: "desc", pageSize: 25 });
    expect(otherScope?.serverSearch).toBeUndefined();
  });

  it("reads the restored mobile catalog once for the matching request and leaves an unprepared link to the client", async () => {
    const f = await seedBase({ plan: "ENTERPRISE" });
    const token = await encode({
      secret: process.env.NEXTAUTH_SECRET!,
      token: { sub: f.adminUser.id, sessionVersion: f.adminUser.sessionVersion },
    });
    request.cookies.set("next-auth.session-token", token);
    const requestKey = "96b98a6c-7a54-4cf4-a216-2e179adc501c";
    const storeId = f.store.id;
    const params = { [productsMobileEntryParam]: requestKey };
    const preferences = JSON.stringify({
      ...defaultProductsTableState,
      storeId,
      search: f.product.sku,
      sort: { key: "onHandQty", direction: "asc" },
      pageSize: 50,
    });
    const scopeKey = buildScopedStorageKey({
      prefix: productsTableStoragePrefix,
      userId: f.adminUser.id,
      organizationId: f.org.id,
    });

    expect(await initial(params)).toBeUndefined();
    expect(await initial({ [productsMobileEntryParam]: "1" })).toBeUndefined();
    request.cookies.set(productsMobileEntryCookie, JSON.stringify([requestKey, scopeKey, preferences]));
    const restored = await initial(params);
    expect(restored?.input).toMatchObject({ storeId, search: f.product.sku, sortKey: "onHandQty", pageSize: 50 });
    expect(restored?.data.list.items.map((item) => item.id)).toEqual([f.product.id]);
    const normalized = new URLSearchParams(restored?.serverSearch);
    expect(normalized.get("storeId")).toBe(storeId);
    expect(normalized.has(productsMobileEntryParam)).toBe(false);
    expect(await initial({ [productsMobileEntryParam]: "95b98a6c-7a54-4cf4-a216-2e179adc501c" })).toBeUndefined();
    expect((await initial({ ...params, storeId, q: "explicit-search" }))?.input.search).toBe("explicit-search");

    request.cookies.set(productsMobileEntryCookie, JSON.stringify([requestKey, "other-scope", preferences]));
    expect(await initial(params)).toBeUndefined();
  });
});
