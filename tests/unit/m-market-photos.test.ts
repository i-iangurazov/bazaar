import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import { directMMarketPhoto, mMarketPhotoSources } from "@/server/services/mMarketPhotoSource";
import { renderMMarketPhoto } from "@/server/services/mMarketPhotos";
import { readCatalogPhotoBytes } from "@/server/services/productImageStorage";

describe("MMarket channel photos", () => {
  it.each([
    [200, 100],
    [100, 200],
    [111, 111],
    [764, 762],
  ])("keeps all four edges within a square, %i × %i", async (width, height) => {
    const original = await sharp({
      create: { width, height, channels: 3, background: "#000000" },
    })
      .png()
      .toBuffer();
    const result = await renderMMarketPhoto(original);
    const { data, info } = await sharp(result).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 1200, height: 1200, channels: 3 });
    const pixel = (x: number, y: number) => data[3 * (y * info.width + x)];
    const xPad = Math.floor((1200 - (1200 * width) / Math.max(width, height)) / 2);
    const yPad = Math.floor((1200 - (1200 * height) / Math.max(width, height)) / 2);
    for (const x of [xPad + 2, 1197 - xPad]) {
      for (const y of [yPad + 2, 1197 - yPad]) expect(pixel(x, y)).toBeLessThan(12);
    }
    if (width !== height) expect(pixel(0, 0)).toBeGreaterThan(240);
  });

  it("retains edge details, honours EXIF orientation and drops metadata", async () => {
    const src = await sharp({ create: { width: 40, height: 20, channels: 3, background: "black" } })
      .composite([
        {
          input: { create: { width: 4, height: 20, channels: 3, background: "red" } },
          left: 0,
          top: 0,
        },
      ])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const out = await renderMMarketPhoto(src);
    const metadata = await sharp(out).metadata();
    expect(metadata.format).toBe("jpeg");
    expect(metadata.exif).toBeUndefined();
    const rgba = await sharp(out).raw().toBuffer();
    const at = (x: number, y: number) => rgba[(1200 * y + x) * 3];
    expect(at(600, 5)).toBeGreaterThan(220);
    expect(at(600, 1195)).toBeLessThan(15);
    expect(at(50, 600)).toBeGreaterThan(240);
  });

  it("flattens transparency to white and rejects disguised text and vector files", async () => {
    const src = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "#00000000" },
    })
      .webp()
      .toBuffer();
    const { channels } = await sharp(await renderMMarketPhoto(src)).stats();
    expect(channels.every((channel) => channel.min === 255)).toBe(true);
    await expect(renderMMarketPhoto(Buffer.from("<html>"))).rejects.toThrow();
    await expect(
      renderMMarketPhoto(
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="10"/>'),
      ),
    ).rejects.toThrow();
  });

  it("orders cover first and removes fragment duplicates without changing source rows", () => {
    const a = "https://example.org/one.jpg";
    const b = "https://example.org/two.png";
    const images = [
      { url: b, position: 3 },
      { url: a + "#alias", position: 1 },
    ];
    expect(mMarketPhotoSources({ photoUrl: a, images })).toEqual([a, b]);
    expect(images[0].url).toEqual(b);
    for (const source of [
      "file:///a.jpg",
      "https://user@host/p.png",
      "data:image/jpeg;base64,xx",
      "/tmp/a.jpg",
    ]) {
      expect(directMMarketPhoto(source)).toBeNull();
    }
  });

  it("refuses private image destinations before attempting download", async () => {
    await expect(readCatalogPhotoBytes("http://127.0.0.1/a.png")).rejects.toThrow(
      "imageDownloadFailed",
    );
  });
});

describe("MMarket photo cache", () => {
  it("reuses only this organization's versioned channel files and collapses repeats to one valid image", async () => {
    const redis = await import("@/server/redis");
    const { prepareMMarketPhotos } = await import("@/server/services/mMarketPhotos");
    const host = "https://photos.example.org";
    const root = host + "/retails/one/products/";
    const hashes = ["1", "2", "3"].map((x) => x.repeat(40));
    const listing = { sku: "sku", images: hashes.map((x) => root + "product/" + x + ".png") };
    const mget = vi
      .fn()
      .mockResolvedValueOnce(hashes)
      .mockResolvedValueOnce(hashes.map(() => hashes[0]));
    vi.stubEnv("REDIS_URL", "redis://localhost");
    vi.stubEnv("IMAGE_STORAGE_PROVIDER", "r2");
    vi.stubEnv("R2_PUBLIC_BASE_URL", host);
    vi.spyOn(redis, "getRedisPublisher").mockReturnValue({ mget } as unknown as ReturnType<
      typeof redis.getRedisPublisher
    >);
    try {
      const [prepared] = await prepareMMarketPhotos("one", [listing]);
      expect(prepared.images).toEqual(hashes.map((x) => root + "mmarket-v1/" + x + ".jpg"));
      expect(listing.images[0]).toContain("product/");
      const [single] = await prepareMMarketPhotos("one", [listing]);
      expect(single.images).toEqual([root + "mmarket-v1/" + hashes[0] + ".jpg"]);
      await expect(prepareMMarketPhotos("one", [{ sku: "empty", images: [] }])).rejects.toThrow(
        "mMarketPhotoCount",
      );
      expect(mget).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });
});
