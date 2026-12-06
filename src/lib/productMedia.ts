export const PRODUCT_MEDIA_HOST = "media.bazaar.kg";

const objectKeyPattern =
  /^retails\/[a-zA-Z0-9_-]+\/products\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp|avif|gif|bmp|tiff?)$/i;
const thumbnailSizes = { thumb: 160, preview: 640 } as const;
type ThumbnailKind = keyof typeof thumbnailSizes;

export const isProductMediaObjectKey = (value: string) =>
  value.length <= 512 && objectKeyPattern.test(value);

export const productMediaPath = (key: string, kind?: ThumbnailKind) =>
  `/${kind ? `${kind}/v1/` : ""}${key}`;

export const parseProductMediaPath = (path: string) => {
  if (!path.startsWith("/")) return null;
  const match = /^\/(thumb|preview)\/v1\//.exec(path);
  const key = path.slice(match?.[0].length ?? 1);
  return isProductMediaObjectKey(key)
    ? { key, size: match ? thumbnailSizes[match[1] as ThumbnailKind] : null }
    : null;
};

export const getProductMediaBaseUrl = () => {
  const value = process.env.R2_MEDIA_BASE_URL?.trim().replace(/\/+$/, "");
  return value === `https://${PRODUCT_MEDIA_HOST}` ? value : null;
};

export const resolveProductMediaUrls = (
  value: string | null | undefined,
): { previewImageUrl?: string; thumbnailUrl?: string } => {
  const media = getProductMediaBaseUrl();
  const legacy = process.env.R2_PUBLIC_BASE_URL?.trim();
  if (
    !value ||
    !media ||
    !legacy ||
    process.env.IMAGE_STORAGE_PROVIDER?.trim().toLowerCase() !== "r2"
  )
    return {};
  try {
    const source = new URL(value);
    const prefix = new URL(`${legacy.replace(/\/+$/, "")}/`);
    if (source.origin !== prefix.origin || !source.pathname.startsWith(prefix.pathname)) return {};
    const key = source.pathname.slice(prefix.pathname.length);
    return isProductMediaObjectKey(key)
      ? {
          previewImageUrl: `${media}${productMediaPath(key, "preview")}`,
          thumbnailUrl: `${media}${productMediaPath(key, "thumb")}`,
        }
      : {};
  } catch {
    return {};
  }
};
