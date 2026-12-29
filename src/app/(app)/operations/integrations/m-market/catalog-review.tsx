"use client";
import { useEffect, useMemo, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Input } from "@/components/ui/input";
import { Alert } from "@/components/ui/alert";
import { ChevronDownIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { QueryErrorState } from "@/components/query-error-state";
import { useToast } from "@/components/ui/toast";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { formatKgsMoney } from "@/lib/currencyDisplay";

import { useDebouncedValue } from "@/lib/use-debounced-value";
import type { readCatalogReviewPage } from "@/server/services/mMarketCatalogReview";
import { CatalogPager } from "./catalog-pager";
import { SellerStatement } from "./seller-statement";
import { MMARKET_SELLER_MAX_AGE_MS, type MMarketSellerSnapshot } from "@/lib/mMarketSeller";
const initialPages = { page: 1, pageSize: 10, failedPage: 1, omittedPage: 1 };
type ReviewPage = Awaited<ReturnType<typeof readCatalogReviewPage>>;
export function CatalogReview({
  storeId,
  close,
  exported,
}: {
  storeId: string;
  close: () => void;
  exported: () => void;
}) {
  const [search, setSearch] = useState("");
  const d = useTranslations("mMarketDrafts");
  const t = useTranslations("mMarketSettings.export");
  const c = useTranslations("mMarketDrafts.channel");
  const errors = useTranslations("errors");
  const locale = useLocale();
  const { toast } = useToast();
  const [accepted, setAccepted] = useState("");
  const [categoryApproval, setCategoryApproval] = useState("");
  const query = trpc.mMarket.review.useQuery(
    { storeId },
    { retry: false, cacheTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false },
  );
  const s = useTranslations("mMarketDrafts.seller");
  const issues = useTranslations("mMarketSettings.issues");
  const comparison = trpc.mMarket.reviewSeller.useMutation({ retry: false, cacheTime: 0 });
  const [snapshot, setSnapshot] = useState<MMarketSellerSnapshot>();
  const [expired, setExpired] = useState(false);
  const result = comparison.data ?? query.data;
  const checked = !!snapshot && comparison.data?.coverage.status === "matched" && !expired;
  const coverage = result?.coverage;
  const previous = useMemo(
    () => new Map(snapshot?.rows.map((p) => [JSON.stringify([p.sku, p.branch_id]), p])),
    [snapshot],
  );
  const [pages, setPages] = useState(initialPages);
  const [loaded, setLoaded] = useState<{ key: string; reviewId: string; data: ReviewPage }>();
  const [pageError, setPageError] = useState(false);
  const term = useDebouncedValue(search.trim(), 220);
  const reviewId = result?.reviewId;
  const fingerprint = result?.fingerprint;
  const first =
    !term &&
    pages.page === 1 &&
    pages.pageSize === 10 &&
    pages.failedPage === 1 &&
    pages.omittedPage === 1;
  const key = JSON.stringify([reviewId, fingerprint, pages, term]);
  const { mutateAsync: readPage } = trpc.mMarket.reviewPage.useMutation({
    retry: false,
    cacheTime: 0,
  });
  useEffect(() => {
    if (!reviewId || !fingerprint || first || expired || pageError || search.trim() !== term)
      return;
    let current = true;
    void readPage({ storeId, reviewId, fingerprint, ...pages, search: term }).then(
      (data) => {
        if (current) {
          setLoaded({ key, reviewId, data });
        }
      },
      () => {
        if (current) {
          setPageError(true);
          setAccepted("");
        }
      },
    );
    return () => {
      current = false;
    };
  }, [
    storeId,
    reviewId,
    fingerprint,
    first,
    pages,
    term,
    search,
    expired,
    pageError,
    key,
    readPage,
  ]);
  const pagePending = search.trim() !== term || (!first && loaded?.key !== key && !pageError);
  const pageData = first || loaded?.reviewId !== reviewId ? result?.firstPage : loaded?.data;
  const changePages = (patch: Partial<typeof initialPages>) => {
    setAccepted("");
    setPages((previous) => ({ ...previous, ...patch }));
  };
  const clearPages = () => {
    setPages(initialPages);
    setLoaded(undefined);
    setPageError(false);
    setSearch("");
  };
  const reset = () => {
    comparison.reset();
    setCategoryApproval("");
    setSnapshot(undefined);
    setAccepted("");
    clearPages();
    setExpired(false);
  };
  const compare = async (next: MMarketSellerSnapshot) => {
    setAccepted("");
    clearPages();
    setExpired(false);
    setSnapshot(undefined);
    setCategoryApproval("");
    try {
      await comparison.mutateAsync({ storeId, snapshot: next });
      setSnapshot(next);
    } catch {
      /* The inline error keeps the file available for retry. */
    }
  };
  const expiresAt = result?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const until = snapshot
      ? Math.min(expiresAt, Date.parse(snapshot.capturedAt) + MMARKET_SELLER_MAX_AGE_MS)
      : expiresAt;
    setExpired(false);
    const handle = setTimeout(
      () => {
        setExpired(true);
        setAccepted("");
      },
      Math.max(0, until - Date.now()),
    );
    return () => clearTimeout(handle);
  }, [snapshot, expiresAt]);
  const send = trpc.mMarket.exportNow.useMutation({ retry: false });
  const ready = trpc.mMarket.exportReadyNow.useMutation({ retry: false });
  const submitting = send.isLoading || ready.isLoading;
  const allowed =
    checked &&
    !comparison.isLoading &&
    result?.canExportReady &&
    (!result.retainedCount || categoryApproval === result.fingerprint) &&
    !result.cooldown.active &&
    !pageError &&
    !pagePending &&
    !search;
  const filtered = pageData?.listings ?? [];
  const renderItem = (item: (typeof filtered)[number]) => (
    <div key={item.sku} className="space-y-1 py-2">
      <div className="flex justify-between gap-3 font-medium">
        <span className="min-w-0 break-words">{item.name}</span>
        <span className="shrink-0">{formatKgsMoney(item.price, locale, null)}</span>
      </div>
      <p className="text-xs text-muted-foreground">{item.sku}</p>
      {item.retainedCategory ? (
        <p className="text-sm">{c("previousCategory", { category: item.retainedCategory })}</p>
      ) : null}
      <dl className="space-y-1 pt-2">
        {item.stock.map((line) => {
          const prior = line.status
            ? previous.get(JSON.stringify([item.sku, line.branch_id]))
            : undefined;
          return (
            <div
              key={line.branch_id}
              className="flex flex-wrap items-baseline justify-between gap-x-3"
            >
              <dt className="min-w-0 break-words">
                {result?.branches.find((b) => b.branchId === line.branch_id)?.name}{" "}
                <span className="text-xs text-muted-foreground">
                  · {line.branch_id}
                  {line.status ? " · " + s(line.status) : ""}
                </span>
              </dt>
              <dd className="font-medium tabular-nums">
                {prior?.quantity != null && prior.quantity !== line.quantity ? (
                  <span className="text-muted-foreground">{prior.quantity} → </span>
                ) : null}
                {line.quantity}
              </dd>
              {prior?.price != null && prior.price !== item.price ? (
                <dd className="w-full text-right text-sm tabular-nums">
                  {formatKgsMoney(prior.price, locale, null)} →{" "}
                  {formatKgsMoney(item.price, locale, null)}
                </dd>
              ) : null}
            </div>
          );
        })}
      </dl>
    </div>
  );
  const submit = async () => {
    if (
      !result ||
      !snapshot ||
      !!search ||
      !allowed ||
      submitting ||
      Date.now() >= result.expiresAt ||
      Date.now() >= Date.parse(snapshot.capturedAt) + MMARKET_SELLER_MAX_AGE_MS ||
      accepted !== result.fingerprint ||
      query.isFetching ||
      query.isError
    )
      return;
    try {
      const response = await (result.canExport ? send : ready).mutateAsync({
        storeId,
        fingerprint: accepted,
        confirmed: true,
        ...(result.retainedCount ? { retainPreviousCategory: true as const } : {}),
        snapshot,
      });
      if (response.job.status === "RATE_LIMITED") {
        setAccepted("");
        toast({ variant: "info", description: t("rateLimited") });
        reset();
        await query.refetch();
        return;
      }
      toast({ variant: "success", description: t("started") });
      exported();
    } catch (e) {
      setAccepted("");
      toast({ variant: "error", description: translateError(errors, e as typeof send.error) });
      reset();
      await query.refetch();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !submitting) close();
      }}
    >
      <DialogContent size="lg" showClose={!submitting}>
        <DialogHeader>
          <DialogTitle>{c("full")}</DialogTitle>
          <DialogDescription>{c("warning")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 py-4 text-sm">
          {query.isError ? (
            <QueryErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : pageError || expired ? (
            <p role="alert" className="text-destructive">
              {pageError ? d("loadError") : errors("productPreparationStale")}
            </p>
          ) : query.isFetching || !result || !pageData ? (
            <Spinner />
          ) : (
            <>
              <p className="font-medium tabular-nums">
                {s("summary", {
                  items: result.listingCount,
                  pairs: result.pairCount,
                })}
              </p>
              {result.zeroCount ? (
                <p role="status">{c("zeroReminder", { count: result.zeroCount })}</p>
              ) : null}
              {result.retainedCount ? (
                <p role="alert">
                  {c("categoryReminder", {
                    count: result.retainedCount,
                    sku: result.retainedExample ?? "",
                  })}
                </p>
              ) : null}
              {result.suspiciousPriceCount ? (
                <Alert variant="warning" role="alert">
                  {c("suspiciousPrices", { count: result.suspiciousPriceCount })}
                </Alert>
              ) : null}
              {result.omitted ? (
                <p role="alert">{c("omitted", { count: result.omitted })}</p>
              ) : null}
              {result.cooldown.active ? (
                <p role="alert">
                  {t("cooldown", {
                    countdown: Math.ceil(result.cooldown.remainingSeconds / 60) + " min",
                  })}
                </p>
              ) : null}
              {result.failedCount ? (
                <details className="group">
                  <Button variant="link" className="px-0" asChild>
                    <summary className="cursor-pointer">
                      {c("skipped", { count: result.failedCount })}
                      <ChevronDownIcon className="h-4 w-4 group-open:rotate-180" aria-hidden />
                    </summary>
                  </Button>
                  {pageData.failedProducts.map((p) => (
                    <p key={p.productId} className="break-words py-1">
                      {p.sku} · {p.name} ·{" "}
                      {p.issues
                        .map((code) => (issues.has(code) ? issues(code) : s("check")))
                        .join(" · ")}
                    </p>
                  ))}
                  <CatalogPager
                    label={c("skipped", { count: result.failedCount })}
                    total={result.failedCount}
                    page={pages.failedPage}
                    pageSize={10}
                    disabled={submitting || pagePending || expired}
                    onChange={(failedPage) => changePages({ failedPage })}
                  />
                </details>
              ) : null}
              {coverage && coverage.status !== "matched" && coverage.status !== "required" ? (
                <p role="alert" className="text-destructive">
                  {s(coverage.status)}
                </p>
              ) : null}
              {coverage?.missingCount ? (
                <details open>
                  <summary className="cursor-pointer font-medium">
                    {s("missing", { count: coverage.missingCount })}
                  </summary>
                  <div key={pages.omittedPage} className="max-h-40 overflow-y-auto py-2">
                    {pageData.missing.map(({ sku, branch_id }) => (
                      <p className="break-words" key={JSON.stringify([sku, branch_id])}>
                        {sku} · {result.branches.find((b) => b.branchId === branch_id)?.name} · ID{" "}
                        {branch_id}
                      </p>
                    ))}
                  </div>
                  <CatalogPager
                    label={s("missing", { count: coverage.missingCount })}
                    total={coverage.missingCount}
                    page={pages.omittedPage}
                    pageSize={10}
                    disabled={submitting || pagePending || expired}
                    onChange={(omittedPage) => changePages({ omittedPage })}
                  />
                </details>
              ) : null}
              {comparison.isError ? (
                <p role="alert" className="text-destructive">
                  {translateError(errors, comparison.error)}
                </p>
              ) : null}
              {result.listingCount === 0 || result.omitted ? (
                result.suspiciousPriceCount ? null : (
                  <p role="alert">{t("disabledFailed")}</p>
                )
              ) : (
                <>
                  {checked && coverage ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium tabular-nums">
                        {s("changes", {
                          added: coverage.added,
                          changed: coverage.changed,
                          same: coverage.unchanged,
                        })}
                      </p>
                      <Button variant="ghost" disabled={submitting} onClick={reset}>
                        {s("reset")}
                      </Button>
                    </div>
                  ) : (
                    <SellerStatement
                      allowEmpty={!!coverage?.allowEmpty}
                      busy={comparison.isLoading}
                      onCompare={(next) => void compare(next)}
                    />
                  )}
                  {result.listingCount > 10 ? (
                    <Input
                      value={search}
                      maxLength={200}
                      disabled={submitting}
                      placeholder={d("search")}
                      aria-label={d("search")}
                      onChange={(e) => {
                        changePages({ page: 1 });
                        setSearch(e.target.value);
                      }}
                    />
                  ) : null}
                  {result.listingCount > 10 ? (
                    <ResponsiveDataList
                      items={filtered}
                      totalItems={pageData.filteredCount}
                      page={pages.page}
                      onPageChange={(page) => changePages({ page })}
                      onPageSizeChange={(pageSize) => changePages({ page: 1, pageSize })}
                      getKey={(item) => item.sku}
                      compactPagination
                      scrollToTopOnPageChange="instant"
                      defaultPageSize={pages.pageSize}
                      renderMobile={renderItem}
                      renderDesktop={(items) => (
                        <div className="divide-y divide-border">{items.map(renderItem)}</div>
                      )}
                      empty={<p>{d("empty")}</p>}
                    />
                  ) : (
                    <div className="divide-y divide-border">{filtered.map(renderItem)}</div>
                  )}
                  {pagePending && !expired ? <Spinner /> : null}
                  {checked && result.retainedCount ? (
                    <label className="flex items-start gap-3">
                      <Checkbox
                        checked={categoryApproval === result.fingerprint}
                        disabled={submitting || pagePending || !!search || pageError}
                        onCheckedChange={(value) => {
                          setAccepted("");
                          setCategoryApproval(value === true ? result.fingerprint : "");
                        }}
                      />
                      {c("retainCategory", { count: result.retainedCount })}
                    </label>
                  ) : null}
                  {checked ? (
                    <label className="flex items-start gap-3">
                      <Checkbox
                        checked={accepted === result.fingerprint}
                        disabled={!allowed || submitting || !!search}
                        onCheckedChange={(v) => setAccepted(v === true ? result.fingerprint : "")}
                      />
                      {c("confirm")}
                    </label>
                  ) : null}
                </>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={submitting} onClick={close}>
            {c("back")}
          </Button>
          {result?.cooldown.active || pageError || expired ? (
            <Button
              disabled={query.isFetching}
              onClick={() => {
                reset();
                void query.refetch();
              }}
            >
              {c("retry")}
            </Button>
          ) : checked ? (
            <Button
              disabled={
                !allowed ||
                submitting ||
                query.isFetching ||
                query.isError ||
                accepted !== result?.fingerprint
              }
              onClick={() => void submit()}
            >
              {submitting ? <Spinner /> : null}
              {c("send", { count: result?.listingCount ?? 0 })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
