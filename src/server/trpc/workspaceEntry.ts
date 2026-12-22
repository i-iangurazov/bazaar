import { Role } from "@prisma/client";
import { cookies, headers } from "next/headers";
import superjson from "superjson";

import type { WorkspaceEntry } from "@/lib/useWorkspaceEntry";
import { canAccessAppRoute } from "@/lib/roleAccess";
import { appReviewDestination } from "@/server/auth/appReviewRouting";
import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { getLogger } from "@/server/logging";
import { ensureRequestId } from "@/server/middleware/requestContext";
import { logProfileSection } from "@/server/profiling/perf";
import type { AuthUser, Context } from "@/server/trpc/trpc";

export async function readWorkspaceEntry(
  pathname: "/dashboard" | "/pos",
  read: (ctx: Context & { user: AuthUser }) => Promise<unknown>,
): Promise<WorkspaceEntry | undefined> {
  const startedAt = Date.now();
  const requestHeaders = await headers();
  if (/\bBazaarNative(?:Android|IOS)?\//i.test(requestHeaders.get("user-agent") ?? "")) return undefined;
  const [token, requestCookies] = await Promise.all([getServerAuthToken(), cookies()]);
  const role = token?.role as Role | undefined;
  if (!token?.sub || !token.organizationId || !role || !Object.values(Role).includes(role) ||
    requestCookies.has("impersonation_session") ||
    appReviewDestination(token, requestHeaders, false)) {
    return undefined;
  }

  const scope = {
    id: token.sub,
    organizationId: token.organizationId,
    role,
    isPlatformOwner: Boolean(token.isPlatformOwner),
    isOrgOwner: Boolean(token.isOrgOwner),
  };
  if (!canAccessAppRoute(pathname, scope)) return undefined;

  const requestId = ensureRequestId(requestHeaders.get("x-request-id"));
  const logger = getLogger(requestId);
  const readStartedAt = Date.now();
  try {
    const data = await read({
      prisma, user: { ...scope, email: token.email ?? "" },
      impersonator: null, impersonationSessionId: null, ip: null, requestId, logger,
    });
    const fetchedAt = Date.now();
    const payload = superjson.stringify(data);
    if (pathname === "/dashboard") {
      logProfileSection({
        logger, scope: "dashboard.bootstrap", section: "initialPageRead", startedAt,
        details: { authWaitMs: readStartedAt - startedAt, readMs: fetchedAt - readStartedAt },
      });
    }
    return { scope, fetchedAt, payload };
  } catch (error) {
    // The regular authenticated query still handles loading, errors and retry.
    logger.warn({ pathname, code: error instanceof Error ? error.name : "UnknownError" }, "Workspace entry read failed");
    return undefined;
  }
}
