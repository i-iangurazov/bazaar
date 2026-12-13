// The preparation screen, store selection and the export worker share this contract.
export const MMARKET_REQUIRED_PHOTOS = 3;

export const directMMarketPhoto = (value: string) => {
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      /\.(jpg|png|webp)$/i.test(url.pathname)
    ) {
      url.hash = "";
      return url.href;
    }
  } catch {
    // A local path, inline image or invalid URL cannot be sent to the marketplace.
  }
  return null;
};

export const mMarketPhotoSources = (product: {
  photoUrl: string | null;
  images: Array<{ url: string; position: number }>;
}) => {
  const sources = new Set<string>();
  const urls = [
    product.photoUrl,
    ...[...product.images].sort((a, b) => a.position - b.position).map((entry) => entry.url),
  ];
  for (const value of urls) {
    const url = value?.trim();
    if (url) sources.add(directMMarketPhoto(url) ?? url);
  }
  return [...sources];
};
