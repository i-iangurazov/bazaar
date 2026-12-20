import { Role } from "@prisma/client";
import { cookies, headers } from "next/headers";
import type { ReactNode } from "react";

import { MMARKET_INITIAL_CATALOG_PAGE } from "@/lib/mMarketCatalogPage";
import { canAccessAppRoute } from "@/lib/roleAccess";
import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { keepBackgroundTaskAlive } from "@/server/jobs/background";
import { getLogger } from "@/server/logging";
import { ensureRequestId } from "@/server/middleware/requestContext";
import type { AuthUser } from "@/server/trpc/trpc";

async function prefetchCatalogForRequest() {
  const [token, cookieStore, requestHeaders] = await Promise.all([
    getServerAuthToken(),
    cookies(),
    headers(),
  ]);
  if (
    !token?.sub ||
    !token.organizationId ||
    (token.role !== Role.ADMIN && token.role !== Role.MANAGER) ||
    cookieStore.has("impersonation_session") ||
    /\bBazaarNative(?:Android|IOS)?\//i.test(requestHeaders.get("user-agent") ?? "") ||
    requestHeaders.has("next-router-prefetch") ||
    requestHeaders.get("purpose") === "prefetch"
  )
    return;

  const user: AuthUser = {
    id: token.sub,
    email: token.email ?? "",
    role: token.role,
    organizationId: token.organizationId,
    isOrgOwner: Boolean(token.isOrgOwner),
    isPlatformOwner: Boolean(token.isPlatformOwner),
  };
  if (!canAccessAppRoute("/operations/integrations/m-market", user)) return;

  const requestId = ensureRequestId(requestHeaders.get("x-request-id"));
  const logger = getLogger(requestId);
  try {
    // Start the same authorized read while the real route is rendering. The
    // client remains the source of displayed data and joins the catalog's
    // bounded, scope-specific single flight when it mounts.
    const { mMarketDraftRouter } = await import("@/server/trpc/routers/mMarketDrafts");
    await mMarketDraftRouter
      .createCaller({
        prisma,
        user,
        impersonator: null,
        impersonationSessionId: null,
        ip: null,
        requestId,
        logger,
      })
      .catalogPage(MMARKET_INITIAL_CATALOG_PAGE);
  } catch (error) {
    logger.warn(
      { code: error instanceof Error ? error.name : "UnknownError" },
      "Initial MMarket catalog read failed",
    );
  }
}

export default function MMarketLayout({ children }: { children: ReactNode }) {
  keepBackgroundTaskAlive(prefetchCatalogForRequest().catch(() => undefined));
  return children;
}
