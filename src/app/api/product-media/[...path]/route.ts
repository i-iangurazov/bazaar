import sharp from "sharp";

import { parseProductMediaPath, PRODUCT_MEDIA_HOST } from "@/lib/productMedia";
import { readProductMediaObject } from "@/server/services/productImageStorage";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ path: string[] }> };

const mediaError = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export const GET = async (request: Request, { params }: RouteContext) => {
  if (request.headers.get("host")?.toLowerCase() !== PRODUCT_MEDIA_HOST) return mediaError(404);
  const target = parseProductMediaPath(`/${(await params).path.join("/")}`);
  if (!target) return mediaError(404);

  try {
    const object = await readProductMediaObject(target.key);
    if (!object) return mediaError(404);
    const headers = new Headers({
      "Cache-Control": "public, max-age=3600",
      "Vercel-CDN-Cache-Control": "public, s-maxage=86400",
      "X-Content-Type-Options": "nosniff",
    });
    if (!target.size) {
      headers.set("Content-Type", object.contentType);
      headers.set("Content-Length", String(object.contentLength));
      if (object.etag) headers.set("ETag", object.etag);
      return new Response(object.body.transformToWebStream(), { headers });
    }

    const bytes = await object.body.transformToByteArray();
    const thumbnail = await sharp(bytes, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: target.size, height: target.size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
    headers.set("Content-Type", "image/webp");
    headers.set("Content-Length", String(thumbnail.length));
    return new Response(new Uint8Array(thumbnail), { headers });
  } catch {
    return mediaError(502);
  }
};
