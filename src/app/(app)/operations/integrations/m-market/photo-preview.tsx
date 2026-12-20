"use client";
/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/spinner";
import { trpc } from "@/lib/trpc";

type Product = {
  id: string;
  name: string;
  sku: string;
  imageUrl: string | null;
  thumbnailUrl?: string | null;
  lastExportedAt: Date | string | null;
};

export function MMarketPhotoPreview({ product, storeId }: { product: Product; storeId: string }) {
  const t = useTranslations("mMarketSettings.photos");
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const thumbnail =
    product.thumbnailUrl && !failedImages.has(product.thumbnailUrl)
      ? product.thumbnailUrl
      : product.imageUrl;
  const preview = trpc.mMarket.previewPhotos.useMutation({ retry: false });
  const load = () => {
    setBroken(false);
    preview.mutate({ productId: product.id, storeId });
  };
  const result = preview.data;
  const label = t("preview", { name: product.name });

  return (
    <>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        className="relative grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-lg border border-border bg-white text-sm text-slate-600 hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          setOpen(true);
          if (!preview.isLoading) load();
        }}
      >
        {thumbnail && !failedImages.has(thumbnail) ? (
          <img
            src={thumbnail}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-11 w-11 object-contain"
            alt=""
            onError={() => setFailedImages((previous) => new Set([...previous, thumbnail]))}
          />
        ) : (
          product.name.trim().charAt(0).toUpperCase() || "#"
        )}
      </button>
      {open ? (
        <Modal
          open={open}
          onOpenChange={setOpen}
          title={t("title")}
          subtitle={product.name + " · " + product.sku.replaceAll("-", "‑")}
          className="sm:max-w-2xl"
          mobileSheet
        >
          <div className="space-y-3 text-sm">
            {preview.isLoading ? (
              <div role="status" className="flex items-center justify-center gap-2 py-10">
                <Spinner className="h-4 w-4" />
                {t("loading")}
              </div>
            ) : preview.isError || broken ? (
              <div role="alert" className="space-y-2">
                <p>{t("failed")}</p>
                <Button type="button" variant="secondary" onClick={load}>
                  {t("retry")}
                </Button>
              </div>
            ) : result ? (
              <>
                <div>
                  <p className="text-xs text-muted-foreground">{t("category")}</p>
                  <p className="font-medium [overflow-wrap:anywhere]">
                    {result.category || t("missingCategory")}
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {result.images.map((url, index) => (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block aspect-square overflow-hidden rounded-lg border border-border bg-white focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <img
                        src={url}
                        alt={t("alt", { name: product.name, index: index + 1 })}
                        onError={() => setBroken(true)}
                        className="h-full w-full object-contain"
                      />
                    </a>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">{t("originals")}</p>
                {result.images.length < result.required ? (
                  <p role="alert" className="text-sm font-medium">
                    {t("missing", { count: result.images.length, required: result.required })}
                  </p>
                ) : null}
                {product.lastExportedAt ? (
                  <p className="rounded-lg bg-muted p-3 text-xs leading-5">{t("replacement")}</p>
                ) : null}
              </>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function MMarketPhotoIssue({ report }: { report: unknown }) {
  const t = useTranslations("mMarketSettings.photos");
  if (!report || typeof report !== "object" || !("photoIssue" in report)) return null;
  const issue = report.photoIssue;
  if (!issue || typeof issue !== "object" || !("sku" in issue) || typeof issue.sku !== "string")
    return null;
  return (
    <p className="mt-1 max-w-64 text-xs [overflow-wrap:anywhere]">
      {"photo" in issue && typeof issue.photo === "number"
        ? t("issue", { sku: issue.sku, index: issue.photo })
        : t("duplicates", { sku: issue.sku })}
    </p>
  );
}
