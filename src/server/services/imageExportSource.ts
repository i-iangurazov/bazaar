import {
  fetchPublicProductImage,
  parseProductImageHttpUrl,
  readLocalProductImage,
} from "@/server/services/productImageFetch";

const mimeToExt: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
};

const extToMime: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const resolvePositiveByteLimit = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

const maxImageBytes = resolvePositiveByteLimit(
  process.env.PRODUCT_IMAGE_MAX_BYTES,
  5 * 1024 * 1024,
);
export const maxZipBytes = resolvePositiveByteLimit(
  process.env.IMAGE_EXPORT_MAX_BYTES,
  512 * 1024 * 1024,
);

export const getExtension = (contentType: string, url: string): string => {
  const mime = contentType.split(";")[0]?.trim() ?? "";
  if (mimeToExt[mime]) return mimeToExt[mime]!;
  const match = url.split("?")[0].match(/\.\w{2,5}$/);
  const ext = match?.[0].toLowerCase();
  return ext && extToMime[ext] ? ext : ".jpg";
};

export const sanitizeFolderName = (name: string) =>
  name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .trim()
    .replace(/^\.+|[. ]+$/g, "") || "product";

export const fetchImageBuffer = async (
  url: string,
  appOrigin: string,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; contentType: string } | null> => {
  if (url.startsWith("/uploads/")) {
    const local = await readLocalProductImage(url, maxImageBytes);
    if (local) {
      const ext = url.split("?")[0].match(/\.\w{2,5}$/)?.[0] ?? "";
      return { buffer: local.buffer, contentType: extToMime[ext] ?? "image/jpeg" };
    }
  }
  const absoluteUrl = parseProductImageHttpUrl(url, new URL(appOrigin));
  const timeout = AbortSignal.timeout(15_000);
  return absoluteUrl
    ? fetchPublicProductImage(absoluteUrl.toString(), {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        maxBytes: maxImageBytes,
      })
    : null;
};
