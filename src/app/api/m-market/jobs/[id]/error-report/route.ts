import { canReadMMarketReport } from "@/server/services/mMarket";
import type { MMarketEnvironment } from "@prisma/client";

import { prisma } from "@/server/db/prisma";
import { getServerAuthToken } from "@/server/auth/token";
import {
  assertCommercePermission,
  resolveCommerceAccessibleStoreIds,
} from "@/server/services/commerceAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = {
  params: Promise<{
    id: string;
  }>;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const hasOwn = (value: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);

const MMARKET_IMPORT_ENDPOINTS: Record<MMarketEnvironment, string> = {
  DEV: "https://dev.m-market.kg/api/crm/products/import_products/",
  PROD: "https://market.mbank.kg/api/crm/products/import_products/",
};

export const GET = async (_request: Request, { params: paramsPromise }: RouteParams) => {
  const params = await paramsPromise;

  const token = await getServerAuthToken();
  if (!token?.organizationId) {
    return new Response(null, { status: 401 });
  }
  const accessUser = {
    id: String(token.sub ?? ""),
    organizationId: String(token.organizationId),
    role: String(token.role ?? ""),
    isOrgOwner: Boolean(token.isOrgOwner),
    isPlatformOwner: Boolean(token.isPlatformOwner),
  };
  let accessibleStoreIds: string[] | null;
  try {
    assertCommercePermission(accessUser, "manageIntegrations");
    accessibleStoreIds = await resolveCommerceAccessibleStoreIds(prisma, accessUser);
  } catch {
    return new Response(null, { status: 403 });
  }

  const job = await prisma.mMarketExportJob.findFirst({
    where: {
      id: params.id,
      orgId: token.organizationId as string,
      ...(accessibleStoreIds ? { storeId: { in: accessibleStoreIds } } : {}),
    },
    select: {
      id: true,
      storeId: true,
      environment: true,
      requestIdempotencyKey: true,
      errorReportJson: true,
      payloadStatsJson: true,
      responseJson: true,
    },
  });

  if (
    !job ||
    !canReadMMarketReport(job.payloadStatsJson, accessibleStoreIds) ||
    (!job.errorReportJson && !job.payloadStatsJson && !job.responseJson)
  ) {
    return new Response(null, { status: 404 });
  }

  const fileName = `mmarket-export-error-${job.id}.json`;
  const existingReport = asRecord(job.errorReportJson) ?? {};
  const payloadStats = asRecord(job.payloadStatsJson);
  const report = {
    ...existingReport,
    ...(hasOwn(existingReport, "jobId") ? {} : { jobId: job.id }),
    ...(hasOwn(existingReport, "environment") ? {} : { environment: job.environment }),
    ...(hasOwn(existingReport, "endpoint")
      ? {}
      : { endpoint: MMARKET_IMPORT_ENDPOINTS[job.environment] }),
    ...(hasOwn(existingReport, "requestIdempotencyKey")
      ? {}
      : { requestIdempotencyKey: job.requestIdempotencyKey }),
    ...(hasOwn(existingReport, "payloadBytes") || typeof payloadStats?.payloadBytes !== "number"
      ? {}
      : { payloadBytes: payloadStats.payloadBytes }),
    ...(hasOwn(existingReport, "payloadStats") || !job.payloadStatsJson
      ? {}
      : { payloadStats: job.payloadStatsJson }),
    ...(hasOwn(existingReport, "networkError") ? {} : { networkError: null }),
    ...(hasOwn(existingReport, "remoteResponse")
      ? {}
      : { remoteResponse: job.responseJson ?? null }),
  };
  const body = `${JSON.stringify(report, null, 2)}\n`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename=\"${fileName}\"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
};
