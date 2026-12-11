import { Readable } from "node:stream";

import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { AppError } from "@/server/services/errors";
import { resolveExportJobDownload } from "@/server/services/exports";
import { loadEffectivePermissionSnapshot } from "@/server/services/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = {
  params: Promise<{
    id: string;
  }>;
};

const textResponse = (message: string, status: number) =>
  new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

const buildContentDisposition = (fileName: string) => {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\\r\n]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
};

export const GET = async (_request: Request, { params: paramsPromise }: RouteParams) => {
  const params = await paramsPromise;

  const token = await getServerAuthToken();
  if (!token?.sub || !token.organizationId) {
    return textResponse("unauthorized", 401);
  }

  try {
    let snapshot;
    try {
      snapshot = await loadEffectivePermissionSnapshot(prisma, {
        id: token.sub,
        role: String(token.role ?? "STAFF"),
        organizationId: String(token.organizationId),
        isPlatformOwner: Boolean((token as { isPlatformOwner?: boolean | null }).isPlatformOwner),
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "FORBIDDEN") {
        return textResponse("exportJobNotFound", 404);
      }
      throw error;
    }
    const download = await resolveExportJobDownload({
      organizationId: String(token.organizationId),
      jobId: params.id,
      user: {
        id: token.sub,
        organizationId: snapshot.organizationId,
        role: snapshot.role,
        isOrgOwner: snapshot.isOrgOwner,
        isPlatformOwner: snapshot.isPlatformOwner,
        canTransferStock: snapshot.canTransferStock,
        permissions: snapshot.permissions,
      },
    });

    const body = Readable.toWeb(download.stream) as ReadableStream<Uint8Array>;

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": download.mimeType,
        "Content-Disposition": buildContentDisposition(download.fileName),
        "Content-Length": String(download.fileSize),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      return textResponse(error.message, error.status);
    }
    return textResponse("exportDownloadFailed", 500);
  }
};
