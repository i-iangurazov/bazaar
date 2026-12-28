import { getServerAuthToken } from "@/server/auth/token";
import { consumeZip } from "@/lib/imageExportStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = async (request: Request) => {
  const token = await getServerAuthToken();
  if (!token?.sub || !token.organizationId) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const downloadToken = searchParams.get("token");
  if (!downloadToken) return new Response("Missing token", { status: 400 });

  let zip;
  try {
    zip = await consumeZip(downloadToken, {
      userId: token.sub,
      organizationId: token.organizationId,
    });
  } catch {
    return new Response("Image export storage unavailable", { status: 503 });
  }
  if (!zip) return new Response("Not found or expired", { status: 404 });

  const fallback = zip.filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(zip.data, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(zip.filename)}`,
    },
  });
};
