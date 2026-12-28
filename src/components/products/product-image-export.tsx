"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { FormActions } from "@/components/form-layout";
import {
  collectProductImages,
  ImageExportError,
  type ImageExportProblem,
  type ImageProgress,
} from "@/lib/imageExportClient";

export function ProductImageExport({
  storeId,
  storeName,
  onClose,
}: {
  storeId?: string;
  storeName?: string;
  onClose: () => void;
}) {
  const t = useTranslations("products");
  const common = useTranslations("common");
  const [progress, setProgress] = useState<ImageProgress>();
  const [resume, setResume] = useState<() => void>();
  const [error, setError] = useState<ImageExportProblem>();
  const [download, setDownload] = useState<{
    links: { href: string; download: string }[];
    missing: string[];
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const urls: string[] = [];
    const pause = () =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", resolveOnAbort, { once: true });
        function resolveOnAbort() {
          resolve();
        }
        setResume(() => () => {
          signal.removeEventListener("abort", resolveOnAbort);
          setResume(undefined);
          resolve();
        });
      });
    void collectProductImages(
      storeId,
      signal,
      (state) => {
        if (!signal.aborted) setProgress(state);
      },
      pause,
    )
      .then(({ archives, missing }) => {
        if (signal.aborted) return;
        const name = (storeName || "products").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
        const links = archives.map((archive, i) => {
          const href = URL.createObjectURL(archive);
          urls.push(href);
          const suffix = archives.length > 1 ? "-" + (i + 1) : "";
          return {
            href,
            download: `images-${name}-${new Date().toISOString().slice(0, 10)}${suffix}.zip`,
          };
        });
        setDownload({ links, missing });
        if (links.length === 1) Object.assign(document.createElement("a"), links[0]).click();
      })
      .catch((reason: unknown) => {
        if (!signal.aborted)
          setError(reason instanceof ImageExportError ? reason.reason : "failed");
      });
    return () => {
      controller.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [storeId, storeName]);

  const percent = progress ? Math.floor((100 * progress.done) / progress.total) : 0;
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("exportImagesProgressTitle")}
    >
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={error === "empty" ? "text-sm" : "text-sm text-danger"}>
            {t(`imageArchive.${error}`)}
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 text-sm font-medium">
              <span className="truncate">
                {download
                  ? t("imageArchive.ready")
                  : progress?.currentName || t("exportImagesProgressLoading")}
              </span>
              {progress && <span className="tabular-nums">{percent}%</span>}
            </div>
            {progress && (
              <>
                <div
                  role="progressbar"
                  aria-label={t("exportImagesProgressTitle")}
                  aria-valuenow={percent}
                  className="h-2 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-primary motion-safe:transition-[width]"
                    style={{
                      width: percent + "%",
                      transitionDuration: percent === 100 ? "0ms" : undefined,
                    }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("exportImagesProgressCount", { done: progress.done, total: progress.total })}
                </p>
              </>
            )}
          </div>
        )}
        {resume && (
          <p role="alert" className="text-sm">
            {t("imageArchive.paused")}
          </p>
        )}
        {download?.missing.length ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-warning">
              {t("imageArchive.missing", { count: download.missing.length })}
            </summary>
            <ul className="mt-2 max-h-40 overflow-y-auto break-words">
              {download.missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </details>
        ) : null}
        <FormActions className="sm:flex-wrap">
          <Button variant="secondary" onClick={onClose}>
            {common(download || error ? "close" : "cancel")}
          </Button>
          {resume && <Button onClick={resume}>{common("tryAgain")}</Button>}
          {download?.links.map((link, i) => (
            <Button key={link.href} asChild>
              <a {...link}>
                {download.links.length === 1
                  ? t("imageArchive.download")
                  : t("imageArchive.part", { number: i + 1, total: download.links.length })}
              </a>
            </Button>
          ))}
        </FormActions>
      </div>
    </Modal>
  );
}
