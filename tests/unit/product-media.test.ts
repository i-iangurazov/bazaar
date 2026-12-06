import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ProductImageStorage from "@/server/services/productImageStorage";

const { readObject } = vi.hoisted(() => ({ readObject: vi.fn() }));
vi.mock("@/server/services/productImageStorage", () => ({
  readProductMediaObject: readObject,
}));

import { GET } from "@/app/api/product-media/[...path]/route";
import { middleware } from "@/middleware";
import { resolveProductMediaUrls } from "@/lib/productMedia";

const media = "https://media.bazaar.kg";
const legacy = "https://public-images.example.invalid";
const objectKey = "retails/org-a/products/product-a/camera-1.jpg";
const originalPath = `/${objectKey}`;
const thumbPath = `/thumb/v1/${objectKey}`;
const previewPath = `/preview/v1/${objectKey}`;
const request = (path: string, method = "GET", host = "media.bazaar.kg") =>
  new NextRequest(`https://${host}${path}`, { headers: { host }, method });
const routeParams = (path: string) => ({
  params: Promise.resolve({ path: path.slice(1).split("/") }),
});

beforeEach(() => readObject.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe("product media CDN", () => {
  it("maps the configured R2 source and keeps unknown origins and unsupported formats outside the CDN", () => {
    vi.stubEnv("IMAGE_STORAGE_PROVIDER", "r2");
    vi.stubEnv("R2_MEDIA_BASE_URL", media);
    vi.stubEnv("R2_PUBLIC_BASE_URL", legacy);
    expect(resolveProductMediaUrls(`${legacy}${originalPath}`)).toEqual({
      previewImageUrl: `${media}${previewPath}`,
      thumbnailUrl: `${media}${thumbPath}`,
    });
    expect(resolveProductMediaUrls(`${legacy}.example.org${originalPath}`)).toEqual({});
    expect(resolveProductMediaUrls(`${legacy}${originalPath.replace(/jpg$/, "svg")}`)).toEqual({});
    expect(resolveProductMediaUrls(`${legacy}/documents/private.jpg`)).toEqual({});
  });

  it("keeps the media hostname limited to product image requests", async () => {
    const rewrite = await middleware(request(thumbPath));
    expect(rewrite.headers.get("x-middleware-rewrite")).toBe(
      `${media}/api/product-media${thumbPath}`,
    );
    expect(rewrite.headers.get("set-cookie")).toBeNull();
    expect((await middleware(request("/login"))).status).toBe(404);
    expect((await middleware(request(originalPath, "PUT"))).status).toBe(404);
    const privatePath = "/exports/org-a/private.jpg";
    expect((await GET(request(privatePath), routeParams(privatePath))).status).toBe(404);
    expect(readObject).not.toHaveBeenCalled();
  });

  it("streams the original and resizes thumbnails with cache headers", async () => {
    const bytes = await sharp({
      create: { width: 800, height: 400, channels: 3, background: "#1254dc" },
    })
      .jpeg()
      .toBuffer();
    readObject.mockResolvedValue({
      contentType: "image/jpeg",
      contentLength: bytes.length,
      etag: '"test-original"',
      body: {
        transformToByteArray: async () => new Uint8Array(bytes),
        transformToWebStream: () => new Response(new Uint8Array(bytes)).body,
      },
    });
    const original = await GET(request(originalPath), routeParams(originalPath));
    expect(original.headers.get("content-type")).toBe("image/jpeg");
    expect(original.headers.get("etag")).toBe('"test-original"');
    expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
    const thumb = await GET(request(thumbPath), routeParams(thumbPath));
    expect(thumb.headers.get("content-type")).toBe("image/webp");
    expect(thumb.headers.get("vercel-cdn-cache-control")).toContain("s-maxage");
    expect(await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).toMatchObject({
      width: 160,
      height: 80,
      format: "webp",
    });
    const preview = await GET(request(previewPath), routeParams(previewPath));
    expect(await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).toMatchObject({
      width: 640,
      height: 320,
      format: "webp",
    });
    expect(readObject).toHaveBeenCalledWith(objectKey);
  });

  it("avoids caching missing objects and temporary storage errors", async () => {
    readObject.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("fixture unavailable"));
    const responses = await Promise.all([
      GET(request(thumbPath), routeParams(thumbPath)),
      GET(request(thumbPath), routeParams(thumbPath)),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([404, 502]);
    expect(
      responses.every((response) => response.headers.get("cache-control") === "no-store"),
    ).toBe(true);
  });
});

it("presigns the browser file type and length without a checksum for an empty body", async () => {
  vi.resetModules();
  vi.stubEnv("HARDENING_PREVIEW_GUARD", "0");
  vi.stubEnv("IMAGE_STORAGE_PROVIDER", "r2");
  vi.stubEnv("R2_ACCOUNT_ID", "test-account");
  vi.stubEnv("R2_ENDPOINT", "https://test-account.r2.cloudflarestorage.com");
  vi.stubEnv("R2_PUBLIC_BASE_URL", legacy);
  vi.stubEnv("R2_BUCKET_NAME", "test-images");
  vi.stubEnv("R2_ACCESS_KEY_ID", "test-access-key");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "test-secret-key");
  const { createProductImageDirectUploadTarget } = await vi.importActual<typeof ProductImageStorage>(
    "@/server/services/productImageStorage",
  );
  const target = await createProductImageDirectUploadTarget({
    organizationId: "test-org",
    contentType: "image/jpeg",
    fileSize: 128,
  });
  expect(target?.headers).toEqual({ "Content-Type": "image/jpeg" });
  expect(new URL(target!.uploadUrl).searchParams.get("X-Amz-SignedHeaders")).toBe(
    "content-length;content-type;host",
  );
  expect(new URL(target!.uploadUrl).searchParams.has("x-amz-checksum-crc32")).toBe(false);
});
