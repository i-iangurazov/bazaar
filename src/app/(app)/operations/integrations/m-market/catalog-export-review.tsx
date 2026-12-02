import type { ComponentProps } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { inferRouterOutputs } from "@trpc/server";

import { QueryErrorState } from "@/components/query-error-state";
import { ViewIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/spinner";
import type { AppRouter } from "@/server/trpc/routers/_app";

export type MMarketCatalogReview = inferRouterOutputs<AppRouter>["mMarket"]["catalogPreflight"];
const failedProductPreviewLimit = 8;

export const formatMMarketCountdown = (seconds: number) => {
  const remaining = Math.max(0, Math.trunc(seconds));
  return `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
};

export const MMarketCatalogExportReview = ({
  open,
  onOpenChange,
  review,
  live,
  error,
  loading,
  sending,
  canSend,
  cooldownSeconds,
  onRecheck,
  onSend,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: MMarketCatalogReview | undefined;
  live: boolean;
  error: ComponentProps<typeof QueryErrorState>["error"];
  loading: boolean;
  sending: boolean;
  canSend: boolean;
  cooldownSeconds: number;
  onRecheck: () => void;
  onSend: () => void;
}) => {
  const t = useTranslations("mMarketSettings");
  const tCommon = useTranslations("common");
  const blocked = review?.blockers.missingStoreMappings ?? [];
  const issueCounts = Object.entries(review?.blockers.byCode ?? {}).filter(([, count]) => count);
  const warningCodes = Object.entries(review?.warnings.byCode ?? {}).filter(([, count]) => count);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("export.reviewTitle")}
      subtitle={t("export.reviewSubtitle")}
      mobileSheet
      className="sm:max-w-2xl"
      footer={
        <ModalFooter className="shrink-0 bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-5">
          <Button type="button" variant="secondary" disabled={sending} onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="button" disabled={!canSend} onClick={onSend}>
            {sending ? <Spinner className="h-4 w-4" /> : null}
            {sending ? tCommon("loading") : t("export.confirmSend")}
          </Button>
        </ModalFooter>
      }
    >
      {loading ? (
        <div className="bazaar-admin-empty min-h-[7rem]" role="status">
          <Spinner className="h-4 w-4" />
          {t("export.reviewLoading")}
        </div>
      ) : error ? (
        <QueryErrorState error={error} onRetry={onRecheck} />
      ) : review ? (
        <div className="space-y-4">
          <Badge variant={live ? "warning" : "muted"}>
            {t(live ? "connection.envProd" : "connection.envDev")}
          </Badge>
          <dl className="grid grid-cols-3 gap-2">
            {([
              ["considered", review.summary.productsConsidered],
              ["ready", review.summary.productsReady],
              ["failed", review.summary.productsFailed],
            ] as const).map(([key, count]) => (
              <div key={key} className="bazaar-admin-info-tile grid content-start gap-1 p-2 sm:p-3">
                <dt className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t(`preflight.metrics.${key}`)}</dt>
                <dd className="text-base font-semibold tabular-nums sm:text-lg">{count}</dd>
              </div>
            ))}
          </dl>
          {review.catalogStores.length ? (
            <section aria-labelledby="m-market-review-stores" className="space-y-2">
              <h3 id="m-market-review-stores" className="text-sm font-medium">{t("export.reviewStores")}</h3>
              <ul className="divide-y divide-border rounded-lg border border-border px-3">
                {review.catalogStores.map((store) => (
                  <li key={store.storeId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
                    <span className="min-w-0 break-words">{store.storeName}</span>
                    <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {t("export.reviewBranch", { id: store.externalStoreId })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {!review.canExport ? (
            <section aria-labelledby="m-market-review-errors" className="bazaar-admin-error space-y-2">
              <h3 id="m-market-review-errors" className="font-medium">{t("export.reviewBlocked")}</h3>
              {blocked.length ? (
                <p>{t("export.reviewMissingBranches", { stores: blocked.map((store) => store.storeName).join(", ") })}</p>
              ) : null}
              {issueCounts.length ? (
                <ul className="list-inside list-disc space-y-1">
                  {issueCounts.map(([code, count]) => (
                    <li key={code}>{t("export.reviewIssue", { issue: t(`issues.${code}`), count: count ?? 0 })}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
          {!review.canExport && review.failedProducts.length ? (
            <section aria-labelledby="m-market-review-products" className="space-y-2">
              <h3 id="m-market-review-products" className="text-sm font-medium">
                {t("export.reviewAffectedProducts", { count: review.summary.productsFailed })}
              </h3>
              <ul className="divide-y divide-border rounded-lg border border-border px-3">
                {review.failedProducts.slice(0, failedProductPreviewLimit).map((product) => {
                  const name = product.name || product.sku || t("export.reviewUnnamedProduct");
                  return (
                    <li key={product.productId} className="flex items-start justify-between gap-3 py-2">
                      <div className="min-w-0 space-y-1">
                        <p className="break-words text-sm font-medium">{name}</p>
                        <p className="break-words text-xs text-muted-foreground">
                          {product.sku ? t("export.reviewProductSku", { sku: product.sku }) : t("issues.MISSING_SKU")}
                        </p>
                        <p className="break-words text-xs text-muted-foreground">
                          {product.issues.map((issue) => t(`issues.${issue}`)).join(" · ")}
                        </p>
                      </div>
                      <IconButton
                        variant="outline"
                        icon={ViewIcon}
                        href={`/products/${encodeURIComponent(product.productId)}`}
                        label={t("export.reviewOpenProduct", { name })}
                      />
                    </li>
                  );
                })}
              </ul>
              {review.summary.productsFailed > failedProductPreviewLimit ? (
                <Link href="/products" prefetch={false} className="inline-flex min-h-8 items-center text-sm text-primary hover:underline">
                  {t("export.reviewOpenProducts", { count: failedProductPreviewLimit, total: review.summary.productsFailed })}
                </Link>
              ) : null}
            </section>
          ) : null}
          {warningCodes.length ? (
            <ul aria-label={t("preflight.metrics.warnings")} className="bazaar-admin-notice list-inside list-disc space-y-1">
              {warningCodes.map(([code]) => <li key={code}>{t(`warnings.${code}`)}</li>)}
            </ul>
          ) : null}
          <p className="bazaar-admin-status-tile-warning">
            {t("export.ruleFullSync")}
          </p>
          {review.cooldown.active ? (
            <div className="flex flex-wrap items-center gap-2">
              {cooldownSeconds > 0 ? (
                <Badge variant="warning">
                  {t("export.cooldown", { countdown: formatMMarketCountdown(cooldownSeconds) })}
                </Badge>
              ) : (
                <Button type="button" variant="secondary" size="sm" onClick={onRecheck}>
                  {t("export.reviewRefresh")}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
};
