import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { prisma } from "@/server/db/prisma";
import { getServerAuthToken } from "@/server/auth/token";
import { exportProductImagesData } from "@/server/services/products/read";
import type { StoreAccessUser } from "@/server/services/storeAccess";
import { storeZipFile } from "@/lib/imageExportStore";
import { ImageExportZipWriter } from "@/server/services/imageExportZip";
import {
  fetchImageBuffer,
  getExtension,
  maxZipBytes,
  sanitizeFolderName,
} from "@/server/services/imageExportSource";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type ExportImagesEvent =
  | { type: "total"; count: number }
  | { type: "progress"; done: number; total: number; name: string }
  | { type: "zipping" }
  | { type: "ready"; token: string; filename: string }
  | { type: "error"; message: string };

export const GET = async (request: Request) => {
  const token = await getServerAuthToken();
  if (!token?.sub || !token.organizationId) return new Response("Unauthorized", { status: 401 });

  const { searchParams, origin: appOrigin } = new URL(request.url);
  const storeId = searchParams.get("storeId") ?? undefined;
  const storeName = searchParams.get("storeName") ?? "products";

  const user: StoreAccessUser = {
    id: token.sub as string,
    organizationId: token.organizationId as string,
    role: token.role as string,
    isOrgOwner: token.isOrgOwner as boolean | null,
    isPlatformOwner: token.isPlatformOwner as boolean | null,
  };

  const encoder = new TextEncoder();
  const send = (data: ExportImagesEvent) => encoder.encode(`data: ${JSON.stringify(data)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      const temporaryDirectory = await mkdtemp(join(tmpdir(), "bazaar-image-export-"));
      const archivePath = join(temporaryDirectory, "images.zip");
      const zip = new ImageExportZipWriter(archivePath, maxZipBytes);
      try {
        const products = await exportProductImagesData({
          prisma,
          organizationId: user.organizationId,
          user,
          storeId,
        });

        controller.enqueue(send({ type: "total", count: products.length }));

        for (let i = 0; i < products.length; i++) {
          if (request.signal.aborted) {
            throw new Error("imageExportAborted");
          }
          const product = products[i]!;
          const folder = sanitizeFolderName(product.name);

          controller.enqueue(
            send({ type: "progress", done: i, total: products.length, name: product.name }),
          );

          for (let j = 0; j < product.images.length; j++) {
            const imageUrl = product.images[j]!;
            const result = await fetchImageBuffer(imageUrl, appOrigin, request.signal).catch(
              () => null,
            );
            if (result) {
              const ext = getExtension(result.contentType, imageUrl);
              await zip.addFile(`${folder}/image-${j + 1}${ext}`, result.buffer);
            }
          }
        }

        controller.enqueue(
          send({ type: "progress", done: products.length, total: products.length, name: "" }),
        );
        controller.enqueue(send({ type: "zipping" }));

        await zip.close();
        const downloadToken = randomUUID();
        const safeStoreName = sanitizeFolderName(storeName);
        const date = new Date().toISOString().slice(0, 10);
        const filename = `images-${safeStoreName}-${date}.zip`;

        await storeZipFile(downloadToken, archivePath, filename, {
          userId: user.id,
          organizationId: user.organizationId,
        });

        controller.enqueue(send({ type: "ready", token: downloadToken, filename }));
      } catch (err) {
        console.error("[export-images] Fatal error:", err);
        controller.enqueue(send({ type: "error", message: "Export failed" }));
      } finally {
        await zip.abort();
        await rm(temporaryDirectory, { recursive: true, force: true });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
};
