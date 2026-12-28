import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { toTRPCError } from "@/server/trpc/errors";
import { getServerAuthToken } from "@/server/auth/token";
import { prisma } from "@/server/db/prisma";
import { exportProductImagesData } from "@/server/services/products/read";
import { ImageExportZipWriter } from "@/server/services/imageExportZip";
import {
  fetchImageBuffer,
  getExtension,
  maxZipBytes,
  sanitizeFolderName,
} from "@/server/services/imageExportSource";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const input = z
  .object({
    storeId: z.string().min(1).max(128).optional(),
    items: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            index: z.number().int().nonnegative(),
            ordinal: z.number().int().positive().max(99999999),
            version: z.string().length(43),
          })
          .strict(),
      )
      .min(1)
      .max(8)
      .optional(),
  })
  .strict();

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function POST(request: Request) {
  const token = await getServerAuthToken();
  if (!token?.sub || !token.organizationId) return new Response(null, { status: 401 });
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return new Response(null, { status: 415 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const { storeId, items } = parsed.data;
  const user = {
    id: token.sub,
    organizationId: token.organizationId as string,
    role: token.role as string,
    isOrgOwner: token.isOrgOwner as boolean | null,
    isPlatformOwner: token.isPlatformOwner as boolean | null,
  };
  // Never take URLs or paths from the browser. Recheck store membership on every batch.
  const rows = await exportProductImagesData({
    prisma,
    user,
    organizationId: user.organizationId,
    storeId,
    productIds: items && [...new Set(items.map(({ id }) => id))],
  }).catch((error: unknown) => {
    const { code } = toTRPCError(error);
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED" || code === "NOT_FOUND") return null;
    throw error;
  });
  if (!rows) return new Response(null, { status: 403 });
  const revision = (row: NonNullable<typeof rows>[number]) =>
    createHash("sha256")
      .update(JSON.stringify([user.id, user.organizationId, storeId, row.id, row.name, row.images]))
      .digest("base64url");
  if (!items) {
    return Response.json(
      {
        maxZipBytes,
        products: rows.map((row) => ({
          id: row.id,
          name: row.name,
          count: row.images.length,
          version: revision(row),
        })),
      },
      { headers },
    );
  }
  const products = new Map(rows.map((row) => [row.id, row]));
  const sources = [];
  for (const item of items) {
    const row = products.get(item.id);
    const url = row?.images[item.index];
    if (!row || !url || revision(row) !== item.version) return new Response(null, { status: 409 });
    const folder = sanitizeFolderName(row.name).slice(0, 75).trim();
    sources.push({ url, path: `${item.ordinal} - ${folder}/image-${item.index + 1}` });
  }
  const { signal } = request;
  const { origin } = new URL(request.url);
  const files = await Promise.all(
    sources.map(async ({ url, path }) => {
      const read = () => fetchImageBuffer(url, origin, signal).catch(() => null);
      const image = (await read()) ?? (signal.aborted ? null : await read());
      return image && { path: path + getExtension(image.contentType, url), buffer: image.buffer };
    }),
  );
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "bazaar-photo-part-"));
  const path = join(dir, "part.zip");
  const zip = new ImageExportZipWriter(path, maxZipBytes);
  try {
    for (const file of files) if (file) await zip.addFile(file.path, file.buffer);
    await zip.close();
    const body = new Blob([new Uint8Array(await readFile(path))]);
    return new Response(body.stream(), {
      headers: {
        ...headers,
        "Content-Type": "application/zip",
        "X-Missing": files.flatMap((file, i) => (file ? [] : [i])).join(","),
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "imageExportTooLarge")
      return new Response(null, { status: 413 });
    throw error;
  } finally {
    await zip.abort();
    await rm(dir, { recursive: true, force: true });
  }
}
