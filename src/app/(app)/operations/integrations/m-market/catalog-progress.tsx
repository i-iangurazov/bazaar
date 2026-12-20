"use client";

import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatNumber } from "@/lib/i18nFormat";
import { toIntlLocale } from "@/lib/locales";
import { defaultTimeZone } from "@/lib/timezone";

type ProjectionInfo = {
  projectionStatus?: {
    state: "BUILDING" | "REFRESHING" | "FAILED" | "READY";
    processed?: number;
    total?: number;
  };
  snapshotAt?: string | Date | null;
  snapshotCompletedAt?: string | Date | null;
  projectionPending?: boolean;
};

export const projectionState = (report?: ProjectionInfo) => report?.projectionStatus?.state;
export const projectionInterval = (report?: ProjectionInfo) => {
  const state = projectionState(report);
  return state === "BUILDING"
    ? 1000
    : state === "REFRESHING"
      ? 4000
      : report?.projectionPending
        ? 2000
        : false;
};

export function CatalogProgress({
  report,
  retry,
  busy,
}: {
  report: ProjectionInfo;
  retry: () => void;
  busy: boolean;
}) {
  const t = useTranslations("mMarketDrafts.channel");
  const locale = useLocale();
  if (!report.projectionStatus) return null;
  const { state, processed, total } = report.projectionStatus;
  if (state === "FAILED") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
        <span className="text-destructive">{t("calculationFailed")}</span>
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={retry}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  const running = state !== "READY";
  const from = report.snapshotAt && new Date(report.snapshotAt);
  const to = report.snapshotCompletedAt && new Date(report.snapshotCompletedAt);
  const period =
    state !== "BUILDING" && from && to && from <= to
      ? new Intl.DateTimeFormat(toIntlLocale(locale), {
          day: "numeric",
          month: locale === "kg" ? "2-digit" : "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: defaultTimeZone,
        }).formatRange(from, to)
      : undefined;
  if (!running && !period) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm tabular-nums text-muted-foreground"
      role="status"
    >
      {running ? (
        <>
          <Spinner className="motion-reduce:animate-none" />
          <span>{state === "REFRESHING" ? t("refreshing") : t("calculating")}</span>
          {processed != null &&
          total != null &&
          total > 0 &&
          processed >= 0 &&
          processed <= total ? (
            <span>
              {formatNumber(processed, locale)} / {formatNumber(total, locale)}
            </span>
          ) : null}
        </>
      ) : null}
      {period ? <span className="text-xs">{t("snapshotPeriod", { period })}</span> : null}
    </div>
  );
}
