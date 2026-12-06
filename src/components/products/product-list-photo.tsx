"use client";

import { useState } from "react";

export const ProductListPhoto = ({
  src,
  preferredSrc,
  alt,
  className,
}: {
  src: string;
  preferredSrc?: string | null;
  alt: string;
  className?: string;
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const selectedSrc = preferredSrc && failedSrc !== preferredSrc ? preferredSrc : src;

  // The optimized URL already refers to a specific output size.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={selectedSrc}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      onError={
        selectedSrc === preferredSrc && selectedSrc !== src
          ? () => setFailedSrc(selectedSrc)
          : undefined
      }
    />
  );
};
