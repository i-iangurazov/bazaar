import { initTRPC, TRPCError } from "@trpc/server";
import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
import { acquisitionCookieName, parseAcquisition, type Acquisition } from "@/lib/acquisition";

import { prisma } from "@/server/db/prisma";
import { assertStartupConfigured } from "@/server/config/startupChecks";
import { isProductionRuntime } from "@/server/config/runtime";
import { getLogger } from "@/server/logging";
import { ensureRequestId } from "@/server/middleware/requestContext";
import { createRateLimiter, type RateLimitConfig } from "@/server/middleware/rateLimiter";
import { Role } from "@prisma/client";
import { assertTrialActive, getOrganizationPlan } from "@/server/services/planLimits";
import { requiredPlanFeature } from "@/server/billing/featurePolicy";
import { getFeatureLockedErrorKey } from "@/server/billing/planCatalog";
import {
  isHotTrpcPath,
  isPerfProfilingEnabled,
  logRuntimeHotPathTiming,
  recordTrpcTiming,
  summarizeHotProcedureInput,
  summarizeHotProcedureOutput,
} from "@/server/profiling/perf";
import { toTRPCError } from "@/server/trpc/errors";
import { AppError } from "@/server/services/errors";
import { withAiPrivacyIdentity } from "@/server/services/aiPrivacy";
import { getAuthTokenFromCookieHeader } from "@/server/auth/token";
import { isBaamIosRequest } from "@/server/services/baamIosPolicy";
import type { AppPermission } from "@/lib/roleAccess";
import { hasPermission } from "@/lib/roleAccess";
import { redactSensitiveFields } from "@/lib/sensitiveFields";
import {
  loadEffectivePermissionSnapshot,
  type PermissionSnapshot,
  type PermissionSource,
} from "@/server/services/permissions";

export type AuthUser = {
  id: string;
  email: string;
  role: Role;
  organizationId: string;
  isPlatformOwner: boolean;
  isOrgOwner: boolean;
  canTransferStock?: boolean;
  permissions?: ReadonlySet<AppPermission>;
  permissionSources?: Partial<Record<AppPermission, PermissionSource>>;
  permissionRevision?: number;
};

export type ImpersonationContext = {
  impersonator: AuthUser;
  impersonationSessionId: string;
};

const parseCookies = (cookieHeader?: string | null) =>
  new Map(
    (cookieHeader ?? "")
      .split(";")
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const [rawKey, ...rest] = pair.split("=");
        return [decodeURIComponent(rawKey), decodeURIComponent(rest.join("="))];
      }),
  );

export const createContext = async ({ req }: FetchCreateContextFnOptions) => {
  await assertStartupConfigured();
  const requestId = ensureRequestId(req.headers.get("x-request-id"));
  const cookieHeader = req.headers.get("cookie") ?? "";
  const forwardedFor = req.headers.get("x-forwarded-for");
  const realIp = req.headers.get("x-real-ip");
  const ip = forwardedFor?.split(",")[0]?.trim() ?? realIp ?? null;
  const cookies = parseCookies(cookieHeader);
  const token = await getAuthTokenFromCookieHeader(cookieHeader);
  const user = token
    ? {
        id: token.sub ?? "",
        email: token.email ?? "",
        role: token.role as Role,
        organizationId: token.organizationId as string,
        isPlatformOwner: Boolean(token.isPlatformOwner),
        isOrgOwner: Boolean(token.isOrgOwner),
      }
    : null;

  let impersonation: ImpersonationContext | null = null;
  let resolvedUser = user;

  const impersonationId = cookies.get("impersonation_session");
  if (user && user.role === Role.ADMIN && impersonationId) {
    const session = await prisma.impersonationSession.findUnique({
      where: { id: impersonationId },
      include: {
        targetUser: {
          select: { id: true, email: true, role: true, organizationId: true, isOrgOwner: true, isActive: true, deletedAt: true },
        },
      },
    });

    if (
      session &&
      !session.revokedAt &&
      session.expiresAt > new Date() &&
      session.createdById === user.id &&
      session.targetUser.isActive && !session.targetUser.deletedAt &&
      session.targetUser.organizationId === user.organizationId
    ) {
      impersonation = { impersonator: user, impersonationSessionId: session.id };
      resolvedUser = {
        id: session.targetUser.id,
        email: session.targetUser.email ?? "",
        role: session.targetUser.role,
        organizationId: session.targetUser.organizationId,
        isPlatformOwner: false,
        isOrgOwner: session.targetUser.isOrgOwner,
      };
    }
  }

  return {
    prisma,
    user: resolvedUser,
    impersonator: impersonation?.impersonator ?? null,
    impersonationSessionId: impersonation?.impersonationSessionId ?? null,
    ip,
    requestId,
    nativeIosBaam: isBaamIosRequest(req),
    logger: getLogger(requestId),
    acquisition:
      req.headers.get("dnt") === "1" || req.headers.get("sec-gpc") === "1"
        ? undefined
        : parseAcquisition(cookies.get(acquisitionCookieName)),
  };
};

export type Context = Omit<Awaited<ReturnType<typeof createContext>>, "acquisition" | "nativeIosBaam"> & {
  acquisition?: Acquisition;
  nativeIosBaam?: boolean;
  permissionSnapshot?: PermissionSnapshot;
};

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error, ctx }) {
    const requestId = ctx?.requestId;
    return {
      ...shape,
      message: error.message,
      data: {
        ...shape.data,
        requestId,
        details: error.cause instanceof AppError ? error.cause.details : undefined,
      },
    };
  },
});

const withTiming = t.middleware(async ({ path, type, ctx, input, next }) => {
  const startedAt = Date.now();
  let outputSummary: Record<string, unknown> | null = null;
  let status: "ok" | "error" = "ok";
  const inputSummary = summarizeHotProcedureInput(path, input);

  try {
    const result = await next();
    outputSummary = summarizeHotProcedureOutput(result.ok ? result.data : null);
    return result;
  } catch (error) {
    status = "error";
    throw error;
  } finally {
    const durationMs = Date.now() - startedAt;
    if (isHotTrpcPath(path)) {
      recordTrpcTiming({
        path,
        type,
        durationMs,
        inputSummary,
        outputSummary,
        status,
      });
      logRuntimeHotPathTiming({
        logger: ctx.logger,
        path,
        type,
        durationMs,
        status,
        inputSummary,
        outputSummary,
      });
      if (isPerfProfilingEnabled()) {
        ctx.logger.info({ path, type, durationMs, status }, "profile trpc timing");
      }
    }
    if (durationMs >= 750) {
      ctx.logger.warn({ path, type, durationMs, status }, "slow trpc procedure");
    }
  }
});

export const rateLimit = (config: RateLimitConfig) => {
  return t.middleware(async ({ ctx, next, path }) => {
    const isTest =
      process.env.NODE_ENV === "test" || process.env.CI === "1" || process.env.CI === "true";
    if (isTest) {
      return next();
    }
    let limiter: ReturnType<typeof createRateLimiter>;
    try {
      limiter = createRateLimiter(config);
    } catch (error) {
      ctx.logger.warn({ path, error }, "rate limiter unavailable");
      if (isProductionRuntime()) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "genericMessage" });
      }
      return next();
    }
    const key = `${ctx.user?.id ?? ctx.ip ?? "anon"}:${path}`;
    try {
      await limiter.consume(key);
    } catch (error) {
      if (error instanceof Error && error.message === "rateLimited") {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "rateLimited" });
      }
      ctx.logger.warn({ path, error }, "rate limiter unavailable");
      if (isProductionRuntime()) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "genericMessage" });
      }
      return next();
    }
    return next();
  });
};

const isAuthed = t.middleware(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "unauthorized" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

/**
 * Reads the current role, membership and organization permission policy for
 * every authenticated business request. A stale JWT is never authorization:
 * the fresh database row replaces token role/owner fields before any role or
 * permission gate runs.
 */
const withPermissions = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "unauthorized" });
  }
  const context = ctx as Context;
  try {
    if (!context.permissionSnapshot) {
      context.permissionSnapshot = await loadEffectivePermissionSnapshot(ctx.prisma, {
        ...ctx.user,
        suppressPlatformOwner: Boolean(ctx.impersonator),
      });
    }
  } catch (error) {
    throw toTRPCError(error);
  }
  const snapshot = context.permissionSnapshot;
  return next({
    ctx: {
      ...ctx,
      permissionSnapshot: snapshot,
      user: {
        ...ctx.user,
        role: snapshot.role,
        organizationId: snapshot.organizationId,
        isOrgOwner: snapshot.isOrgOwner,
        isPlatformOwner: snapshot.isPlatformOwner,
        canTransferStock: snapshot.canTransferStock,
        permissions: snapshot.permissions,
        permissionSources: snapshot.sources,
        permissionRevision: snapshot.revision,
      },
    },
  });
});

const redactSensitiveResponse = t.middleware(async ({ ctx, next }) => {
  const result = await next();
  if (!result.ok || !ctx.user) return result;
  const hideCost = !hasPermission(ctx.user, "viewProductCost");
  const hideProfit = hideCost || !hasPermission(ctx.user, "viewProfitMetrics");
  if (!hideCost && !hideProfit) return result;
  return {
    ...result,
    data: redactSensitiveFields(result.data, { hideCost, hideProfit }),
  };
});

const ensureActivePlan = t.middleware(async ({ ctx, next, type, path }) => {
  const feature = requiredPlanFeature(path);
  if (!ctx.user || (type !== "mutation" && !feature)) {
    return next();
  }
  if (path.startsWith("billing.")) {
    return next();
  }
  try {
    const org = type === "mutation" ? await assertTrialActive(ctx.user.organizationId)
      : await getOrganizationPlan(ctx.user.organizationId);
    if (feature && !org.entitlements.features[feature]) {
      const errorFeature = feature === "priceBooks" && org.billingCatalogVersion === "2026-10"
        ? "storePrices" : feature;
      throw new AppError(getFeatureLockedErrorKey(errorFeature), "FORBIDDEN", 403, { feature: errorFeature });
    }
  } catch (error) {
    throw toTRPCError(error);
  }
  return next();
});

const hasRole = (roles: Role[]) =>
  t.middleware(({ ctx, next }) => {
    if (!ctx.user || !roles.includes(ctx.user.role)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  });

const baseProcedure = t.procedure.use(withTiming).use(({ ctx, next }) => ctx.user
  ? withAiPrivacyIdentity({ userId: ctx.user.id, organizationId: ctx.user.organizationId,
      impersonating: Boolean(ctx.impersonator) }, next)
  : next());

export const router = t.router;
export const publicProcedure = baseProcedure;
// Privacy controls and account erasure must remain available after plan expiry,
// and an administrator impersonating a person cannot consent or erase for them.
export const personalAccountProcedure = baseProcedure.use(isAuthed).use(({ ctx, next }) => {
  if (ctx.impersonator) throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  return next();
});
const authedProcedure = baseProcedure
  .use(isAuthed)
  .use(withPermissions)
  .use(redactSensitiveResponse);

/**
 * Role procedures keep the legacy FORBIDDEN response for an absent session,
 * then re-check the fresh database role after the permission snapshot loads.
 */
const roleAuthedProcedure = (roles: Role[]) => baseProcedure
  .use(hasRole(roles))
  .use(withPermissions)
  .use(redactSensitiveResponse)
  .use(hasRole(roles));

export const requirePermission = (permission: AppPermission) =>
  t.middleware(({ ctx, next }) => {
    if (!ctx.user || !hasPermission(ctx.user, permission)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
    }
    return next();
  });
export const protectedProcedure = authedProcedure.use(ensureActivePlan);
// WhatsApp recovery (stop, human takeover, read history) remains available after expiry.
// Each service independently checks current role/store and requires a paid plan for costly actions.
export const whatsappProcedure = baseProcedure.use(isAuthed).use(async ({ ctx, next, type }) => {
  if (type === "mutation" && ctx.impersonator) throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  try { return await next(); } catch (error) { throw toTRPCError(error); }
});
export const managerProcedure = roleAuthedProcedure([Role.ADMIN, Role.MANAGER])
  .use(ensureActivePlan);
// Read-only POST endpoints keep large ID batches out of URLs and preserve the
// same historical read access as queries. Never use this for business writes.
export const managerReadProcedure = roleAuthedProcedure([Role.ADMIN, Role.MANAGER]);
export const adminProcedure = roleAuthedProcedure([Role.ADMIN]).use(ensureActivePlan);
export const cashierProcedure = roleAuthedProcedure([
  Role.ADMIN,
  Role.MANAGER,
  Role.STAFF,
  Role.CASHIER,
]).use(ensureActivePlan);
export const printingProcedure = roleAuthedProcedure([
  Role.ADMIN,
  Role.MANAGER,
  Role.CASHIER,
]).use(ensureActivePlan);

const isPlatformOwner = t.middleware(({ ctx, next }) => {
  if (!ctx.user || !ctx.user.isPlatformOwner) {
    throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

const isOrgOwner = t.middleware(({ ctx, next }) => {
  if (!ctx.user || !ctx.user.isOrgOwner) {
    throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

const isAdminOrOrgOwner = t.middleware(({ ctx, next }) => {
  if (!ctx.user || (ctx.user.role !== Role.ADMIN && !ctx.user.isOrgOwner)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "forbidden" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const platformOwnerProcedure = authedProcedure.use(isPlatformOwner);
export const orgOwnerProcedure = authedProcedure.use(isOrgOwner).use(ensureActivePlan);
export const adminOrOrgOwnerProcedure = authedProcedure
  .use(isAdminOrOrgOwner)
  .use(ensureActivePlan);
