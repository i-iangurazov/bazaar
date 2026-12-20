"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";

const active = (status?: string | null) => status === "QUEUED" || status === "PROCESSING";

export function useDraftPhotoJob(onSettled: () => void) {
  const query = trpc.mMarket.drafts.photoJob.useQuery(undefined, {
    retry: false,
    refetchInterval: (job) => (active(job?.status) ? 3000 : false),
  });
  const seen = useRef<{ id: string; status: string } | null | undefined>(undefined);
  const job = query.data;
  useEffect(() => {
    if (!query.isSuccess) return;
    const previous = seen.current;
    seen.current = job ? { id: job.id, status: job.status } : null;
    if (
      job &&
      previous !== undefined &&
      (!previous || active(previous.status) || previous.id !== job.id) &&
      !active(job.status)
    )
      onSettled();
  }, [job, query.isSuccess, onSettled]);
  return {
    query,
    job,
    running: active(job?.status),
    canStart: query.isSuccess && !active(job?.status),
  };
}

export function DraftPhotoJobNotice({
  state,
  onFailures,
}: {
  state: ReturnType<typeof useDraftPhotoJob>;
  onFailures?: () => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const errors = useTranslations("errors");
  const { job, query, running } = state;
  const cancel = trpc.mMarket.drafts.cancelPhotoJob.useMutation({
    onSettled: () => void query.refetch(),
    retry: false,
  });
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
        {t("photoJobStatusError")}
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  if (!job) return null;
  if (!running && job.status === "COMPLETED" && job.successCount === job.totalCount) {
    return (
      <p className="text-xs tabular-nums text-muted-foreground" role="status">
        {t("photoJobTitle")} · {t("photoJobSuccess", { count: job.successCount })}
      </p>
    );
  }
  const ratio = job.totalCount ? Math.min(100, (job.processedCount / job.totalCount) * 100) : 0;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("photoJobTitle")}</p>
          <p className="text-xs tabular-nums text-muted-foreground" role="status">
            {t(`photoJob.${job.status}`)} ·{" "}
            {t("photoJobProgress", { done: job.processedCount, total: job.totalCount })}
          </p>
        </div>
        {running ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={cancel.isLoading || job.cancellationRequested}
            onClick={() => cancel.mutate({ jobId: job.id })}
          >
            {job.cancellationRequested ? t("batch.stopping") : t("stop")}
          </Button>
        ) : job.failures.length > 0 && onFailures ? (
          <Button variant="secondary" size="sm" onClick={onFailures}>
            {t("photoJobReview", { count: job.failures.length })}
          </Button>
        ) : null}
      </div>
      <div
        className="h-1.5 rounded-full bg-border"
        role="progressbar"
        aria-label={t("photoJobTitle")}
        aria-valuenow={job.processedCount}
        aria-valuemax={job.totalCount}
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
          style={{ width: ratio + "%" }}
        />
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>{t("photoJobSuccess", { count: job.successCount })}</span>
        <span>{t("batch.errors", { count: job.failedCount })}</span>
        <span>{t("photoJobSkipped", { count: job.skippedCount })}</span>
      </p>
      {job.errorMessage && t.has(`batch.${job.errorMessage}`) ? (
        <p className="text-sm text-danger" role="alert">
          {t(`batch.${job.errorMessage}`)}
        </p>
      ) : null}
      {cancel.isError ? (
        <p className="text-sm text-danger" role="alert">
          {translateError(errors, cancel.error)}
        </p>
      ) : null}
    </div>
  );
}
