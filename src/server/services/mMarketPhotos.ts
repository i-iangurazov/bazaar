import { createHash } from "node:crypto";
import { getRedisPublisher } from "@/server/redis";

import { AppError } from "./errors";
import { directMMarketPhoto, MMARKET_REQUIRED_PHOTOS } from "./mMarketPhotoSource";
import { readCatalogPhotoBytes, uploadProductImageBuffer } from "./productImageStorage";

const side = 1200;
const white = "#ffffff";

// Decode a single raster, honour camera orientation and retain all four edges.
// Strip EXIF (including location). Never mutate the original product asset.
export async function renderMMarketPhoto(buffer: Buffer) {
  const { default: sharp } = await import("sharp");
  const photo = sharp(buffer, { limitInputPixels: 40_000_000, failOn: "error" });
  const metadata = await photo.metadata();
  if (!["jpeg", "png", "webp"].includes(metadata.format) || (metadata.pages ?? 1) !== 1) {
    throw new Error("imageInvalidType");
  }
  return photo
    .rotate()
    .flatten({ background: white })
    .resize(side, side, { fit: "contain", position: "centre", background: white })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

// Only immutable Bazaar assets can skip re-encoding. External providers can
// replace a photo at the same URL. Never put their URL or query string in Redis.
async function photoCache(organizationId: string, sources: string[]) {
  const cache = new Map<string, string>();
  const base = process.env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (
    process.env.IMAGE_STORAGE_PROVIDER !== "r2" ||
    !base?.startsWith("https://") ||
    !process.env.REDIS_URL
  ) {
    return { cache };
  }
  const prefix = base + "/retails/" + organizationId + "/products/";
  const keys = new Map<string, string>();
  for (const url of sources) {
    if (
      url.startsWith(prefix) &&
      /^[a-zA-Z0-9_-]+\/[0-9a-f]{40}\.(jpg|webp|png)$/.test(url.slice(prefix.length))
    ) {
      keys.set(url, "mmarket:photo:v1:" + createHash("sha256").update(url).digest("hex"));
    }
  }
  if (!keys.size) return { cache };
  try {
    const redis = getRedisPublisher();
    if (!redis) return { cache };
    const items = [...keys.entries()];
    for (let i = 0; i < items.length; i += 500) {
      const batch = items.slice(i, i + 500);
      const hits = await redis.mget(...batch.map(([, key]) => key));
      hits.forEach((hash, index) => {
        if (hash && /^[0-9a-f]{40}$/.test(hash)) {
          cache.set(batch[index][0], prefix + "mmarket-v1/" + hash + ".jpg");
        }
      });
    }
    return {
      cache,
      remember: async (url: string, result: string) => {
        const key = keys.get(url);
        const hash = result.match(/\/mmarket-v1\/([0-9a-f]{40})\.jpg$/)?.[1];
        if (key && hash && result.startsWith(prefix)) {
          await redis.set(key, hash, "EX", 86400).catch(() => undefined);
        }
      },
    };
  } catch {
    return { cache };
  }
}

type Listing = { sku: string; images: string[] };

async function preparePhoto(organizationId: string, source: string) {
  const url = directMMarketPhoto(source);
  if (!url) throw new Error("imageInvalidType");
  const original = await readCatalogPhotoBytes(url);
  const buffer = await renderMMarketPhoto(original);
  const uploaded = await uploadProductImageBuffer({
    organizationId,
    productId: "mmarket-v1",
    buffer,
    contentType: "image/jpeg",
  });
  const result = directMMarketPhoto(uploaded.url);
  if (!result || !result.startsWith("https://") || !result.endsWith(".jpg")) {
    throw new Error("imageStorageUnavailable");
  }
  return result;
}

// Use the same preparation for a single settings preview and a complete export.
// A failure must stop the entire snapshot, since omission can zero a previous offer.
export async function prepareMMarketPhotos<T extends Listing>(
  organizationId: string,
  products: T[],
  preview = false,
): Promise<T[]> {
  const outputs = products.map((item) => ({
    ...item,
    images: new Array<string>(item.images.length),
  }));
  const work = products.flatMap(({ images, sku }, row) =>
    images.map((url, column) => ({ url, row, column, sku })),
  );
  const { cache, remember } = await photoCache(
    organizationId,
    work.map(({ url }) => url),
  );
  const prepare = async (url: string) => {
    const cached = cache.get(url);
    if (cached) return cached;
    const result = await preparePhoto(organizationId, url);
    await remember?.(url, result);
    return result;
  };
  const bySource = new Map<string, Promise<string>>();
  let cursor = 0;
  let failure: AppError | undefined;
  const worker = async () => {
    while (!failure && cursor < work.length) {
      const { url, row, column, sku } = work[cursor++];
      try {
        const pending = bySource.get(url) ?? prepare(url);
        bySource.set(url, pending);
        outputs[row].images[column] = await pending;
      } catch {
        failure ??= new AppError("mMarketPhotoFailed", "BAD_REQUEST", 400, {
          sku,
          photo: column + 1,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, work.length) }, worker));
  if (failure) throw failure;
  for (const output of outputs) {
    output.images = [...new Set(output.images)];
    if (!preview && output.images.length < MMARKET_REQUIRED_PHOTOS) {
      throw new AppError("mMarketPhotoCount", "BAD_REQUEST", 400, { sku: output.sku });
    }
  }
  return outputs;
}
