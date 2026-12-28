"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Spinner } from "@/components/ui/spinner";
import { translateError } from "@/lib/translateError";

const active = (status?: string | null) => status === "QUEUED" || status === "PROCESSING";

export function useCatalogLocalJob(enabled: boolean, onSettled: () => void, selectionId?: string) {
  const query = trpc.mMarket.drafts.local.status.useQuery(
    { selectionId },
    {
      enabled,
      retry: false,
      refetchOnWindowFocus: false,
      refetchInterval: (job) => (active(job?.status) ? 3000 : false),
      refetchIntervalInBackground: false,
    },
  );
  const observed = useRef<{ id: string; status: string } | null | undefined>(undefined);
  const job = query.data;
  useEffect(() => {
    if (!enabled || !query.isSuccess) return;
    const previous = observed.current;
    observed.current = job ? { id: job.id, status: job.status } : null;
    if (
      job &&
      previous !== undefined &&
      (!previous || active(previous.status) || previous.id !== job.id) &&
      !active(job.status)
    )
      onSettled();
  }, [enabled, job, query.isSuccess, onSettled]);
  return { query, job, running: active(job?.status), enabled };
}

export function CatalogLocalJobNotice({ state }: { state: ReturnType<typeof useCatalogLocalJob> }) {
  const t = useTranslations("mMarketDrafts");
  const errors = useTranslations("errors");
  const { job, query, running, enabled } = state;
  const cancel = trpc.mMarket.drafts.local.cancel.useMutation({
    retry: false,
    onSettled: () => void query.refetch(),
  });
  const [failuresOpen, setFailuresOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const retryId = useRef<{ jobId: string; requestId: string } | undefined>(undefined);
  const retry = trpc.mMarket.drafts.local.retry.useMutation({ retry: false });
  const failurePage = trpc.mMarket.drafts.local.failures.useQuery(
    {
      jobId: job?.id ?? "00000000-0000-0000-0000-000000000000",
      offset: (page - 1) * pageSize,
      limit: pageSize,
    },
    {
      enabled: failuresOpen && !!job,
      retry: false,
      keepPreviousData: true,
      refetchOnWindowFocus: false,
    },
  );
  const retryFailed = async () => {
    if (!job) return;
    if (retryId.current?.jobId !== job.id)
      retryId.current = { jobId: job.id, requestId: crypto.randomUUID() };
    try {
      await retry.mutateAsync(retryId.current);
      retryId.current = undefined;
      setFailuresOpen(false);
      void query.refetch();
    } catch {
      /* Keep the exact idempotency key and selection for retry. */
    }
  };
  if (!enabled) return null;
  if (query.isError)
    return (
      <div className="flex items-center gap-2 text-sm" role="alert">
        <span>{t("loadError")}</span>
        <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  if (!job) return null;
  const unfinished = Math.max(0, job.totalCount - job.processedCount);
  const ratio = job.totalCount ? Math.min(100, (100 * job.processedCount) / job.totalCount) : 0;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("localJob.title")}</p>
          <p className="text-xs tabular-nums text-muted-foreground" role="status">
            {t(`localJob.${job.status}`)} ·{" "}
            {t("progress", { done: job.processedCount, total: job.totalCount })}
            {job.failedCount ? " · " + t("batch.errors", { count: job.failedCount }) : ""}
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
        ) : job.failedCount ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPage(1);
              setFailuresOpen(true);
            }}
          >
            {t("localJob.review")}
          </Button>
        ) : unfinished ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={retry.isLoading}
            onClick={() => void retryFailed()}
          >
            {retry.isLoading ? <Spinner /> : null}
            {t("batch.continue", { count: unfinished })}
          </Button>
        ) : null}
      </div>
      <div
        className="h-1.5 rounded-full bg-border"
        role="progressbar"
        aria-label={t("localJob.title")}
        aria-valuenow={job.processedCount}
        aria-valuemin={0}
        aria-valuemax={Math.max(1, job.totalCount)}
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
          style={{ width: `${ratio}%` }}
        />
      </div>
      {job.status === "SUCCEEDED" ? (
        <p className="text-xs text-muted-foreground">
          {job.action === "create"
            ? t("localJob.created", { count: job.createdCount })
            : job.action === "match" || job.updatedCount > job.filledCount
              ? t("localJob.updated", { count: job.updatedCount })
              : job.filledCount
                ? t("localResult", { count: job.filledCount })
                : t("unchanged")}
        </p>
      ) : null}
      {cancel.isError ? (
        <p className="text-xs text-destructive" role="alert">
          {translateError(errors, cancel.error)}
        </p>
      ) : null}
      {retry.isError && !failuresOpen ? (
        <p role="alert" className="text-xs text-danger">
          {translateError(errors, retry.error)}
        </p>
      ) : null}
      {failuresOpen ? (
        <Dialog open onOpenChange={setFailuresOpen}>
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>
                {t("localJob.review")} · {job.failedCount}
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              {failurePage.isError ? (
                <div role="alert" className="flex items-center gap-2 text-sm">
                  {t("loadError")}
                  <Button size="sm" variant="ghost" onClick={() => void failurePage.refetch()}>
                    {t("retry")}
                  </Button>
                </div>
              ) : !failurePage.data ? (
                <Spinner />
              ) : (
                <ResponsiveDataList
                  items={failurePage.data.failures}
                  page={page}
                  totalItems={failurePage.data.totalCount}
                  defaultPageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setPage(1);
                  }}
                  getKey={(item) => item.productId}
                  compactPagination
                  renderDesktop={(items) => (
                    <div className="divide-y divide-border">
                      {items.map((item) => (
                        <div
                          className="flex items-center justify-between gap-3 py-3 text-sm"
                          key={item.productId}
                        >
                          <div className="min-w-0 break-words">
                            {item.name || item.sku || item.productId}
                            {item.sku && item.name ? (
                              <span className="block text-xs text-muted-foreground">
                                {item.sku}
                              </span>
                            ) : null}
                          </div>
                          <span className="shrink-0 text-danger">
                            {t.has(`batch.${item.errorMessage}`)
                              ? t(`batch.${item.errorMessage}`)
                              : t("batch.uncertain")}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  renderMobile={(item) => (
                    <div className="space-y-1 py-2 text-sm">
                      <p className="break-words">{item.name || item.sku || item.productId}</p>
                      <p className="text-xs text-danger">
                        {t.has(`batch.${item.errorMessage}`)
                          ? t(`batch.${item.errorMessage}`)
                          : t("batch.uncertain")}
                      </p>
                    </div>
                  )}
                  mobileItemsClassName="divide-y divide-border"
                />
              )}
              {retry.isError ? (
                <p role="alert" className="text-sm text-danger">
                  {translateError(errors, retry.error)}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setFailuresOpen(false)}>
                {t("cancel")}
              </Button>
              <Button disabled={retry.isLoading || running} onClick={() => void retryFailed()}>
                {retry.isLoading ? <Spinner /> : null}
                {unfinished
                  ? t("batch.continue", { count: unfinished + job.failedCount })
                  : t("localJob.retryFailed")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
