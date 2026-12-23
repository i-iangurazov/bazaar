import { Suspense } from "react";
import { Role } from "@prisma/client";
import { cookies, headers } from "next/headers";

import { PageLoading } from "@/components/page-loading";

import { hasListUrl, writeListUrl } from "@/lib/list-url-state";
import {
  getProductsBootstrapInput,
  parseProductsListPreferences,
  productListFields,
  productsListPreferencesCookie,
  productsListUrlParams,
  productsTableStateFromUrl,
} from "@/lib/products-table-state";
import { canAccessAppRoute } from "@/lib/roleAccess";
import { productsMobileEntryCookie, productsMobileEntryParam, readProductsMobileEntry } from "@/lib/products-mobile-entry";
import { appReviewDestination } from "@/server/auth/appReviewRouting";
import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { getLogger } from "@/server/logging";
import { ensureRequestId } from "@/server/middleware/requestContext";
import { logProfileSection } from "@/server/profiling/perf";
import { productsBootstrapRouter } from "@/server/trpc/routers/productsBootstrap";
import type { AuthUser } from "@/server/trpc/trpc";

import ProductsWorkspace, { type InitialProducts } from "./products-workspace";

type ProductsPageParams = Record<string, string | string[] | undefined>;

async function readInitialProducts(params: Promise<ProductsPageParams>): Promise<InitialProducts | undefined> {
  const requestHeaders = await headers();
  // A soft iOS navigation already owns its authenticated, scoped query client.
  // Render the workspace immediately, then let its regular list query reuse
  // matching data and revalidate. Keep the server bootstrap on document loads.
  if (requestHeaders.get("rsc") === "1" &&
      /\bBazaarNativeIOS\//i.test(requestHeaders.get("user-agent") ?? "")) return undefined;

  const authStartedAt = Date.now();
  const auth = getServerAuthToken().then((token) => ({ token, authWaitMs: Date.now() - authStartedAt }));
  const [{ token, authWaitMs }, cookieStore, searchParams] = await Promise.all([
    auth, cookies(), params,
  ]);
  const role = token?.role as Role | undefined;
  // Support and App Review have their own routing/identity rules. The ordinary
  // authenticated query still handles those paths.
  if (!token?.sub || !token.organizationId || !role || !Object.values(Role).includes(role) ||
    cookieStore.has("impersonation_session") || appReviewDestination(token, requestHeaders, false)) {
    return undefined;
  }
  const scope = {
    id: token.sub,
    organizationId: token.organizationId,
    role,
    isPlatformOwner: Boolean(token.isPlatformOwner),
    isOrgOwner: Boolean(token.isOrgOwner),
  };
  if (!canAccessAppRoute("/products", scope)) return undefined;

  const user: AuthUser = { ...scope, email: token.email ?? "" };
  const requestId = ensureRequestId(requestHeaders.get("x-request-id"));
  const logger = getLogger(requestId);
  const startedAt = Date.now();
  const listParams = productsListUrlParams(searchParams);
  const mobileEntry = listParams.has(productsMobileEntryParam) && !hasListUrl(listParams, productListFields);
  const restored = mobileEntry ? readProductsMobileEntry(
    cookieStore.get(productsMobileEntryCookie)?.value,
    listParams.get(productsMobileEntryParam),
    scope,
  ) : undefined;
  // With no transferred state, the browser must restore its own filters before
  // reading the list. A guessed server read would only duplicate that request.
  if (mobileEntry && !restored) return undefined;
  listParams.delete(productsMobileEntryParam);
  const preferences = parseProductsListPreferences(cookieStore.get(productsListPreferencesCookie)?.value, scope);
  const tableState = restored ?? productsTableStateFromUrl(listParams, preferences);
  const input = getProductsBootstrapInput(tableState, role === Role.ADMIN || role === Role.MANAGER);
  const completeListUrl =
    listParams.get("list") === "1" && listParams.has("storeId") &&
    productListFields.every((field) => !field.preference || listParams.has(field.param));
  // A sparse link that still names the search (via q, query or the search
  // alias) carries a canonical, server-readable filter. Preserve it so the
  // client hydrates the same filtered list instead of a guessed empty one.
  const hasSearchParam = ["q", "query", "search"].some((key) => listParams.has(key));
  const serverSearch = restored || completeListUrl || hasSearchParam || (preferences && hasListUrl(listParams, productListFields))
    ? writeListUrl(listParams, tableState, productListFields).toString()
    : undefined;
  try {
    const data = await productsBootstrapRouter.createCaller({
      prisma, user, impersonator: null, impersonationSessionId: null, ip: null, requestId, logger,
    }).products.bootstrap(input);
    logProfileSection({
      logger, scope: "products.bootstrap", section: "initialPageRead", startedAt,
      details: { items: data.list.items.length, authWaitMs, ...(restored ? { mobileEntry: true } : {}) },
      slowThresholdMs: restored || authWaitMs >= 150 ? 0 : 150,
    });
    return { scope, input, data, fetchedAt: Date.now(), serverSearch };
  } catch (error) {
    // Render the workspace and let its authenticated query present recovery.
    logger.warn({ code: error instanceof Error ? error.name : "UnknownError" }, "Initial products read failed");
    return undefined;
  }
}

async function ProductsEntry({ searchParams }: { searchParams: Promise<ProductsPageParams> }) {
  return <ProductsWorkspace initialProducts={await readInitialProducts(searchParams)} />;
}

export default function ProductsPage({ searchParams }: { searchParams: Promise<ProductsPageParams> }) {
  return (
    <Suspense fallback={<PageLoading />}>
      <ProductsEntry searchParams={searchParams} />
    </Suspense>
  );
}
