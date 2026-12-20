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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { QueryErrorState } from "@/components/query-error-state";
import { useToast } from "@/components/ui/toast";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { formatKgsMoney } from "@/lib/currencyDisplay";

import { SellerStatement } from "./seller-statement";
import { MMARKET_SELLER_MAX_AGE_MS, type MMarketSellerSnapshot } from "@/lib/mMarketSeller";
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
  const query = trpc.mMarket.preflight.useQuery(
    { storeId },
    { retry: false, cacheTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false },
  );
  const s = useTranslations("mMarketDrafts.seller");
  const issues = useTranslations("mMarketSettings.issues");
  const comparison = trpc.mMarket.compareSeller.useMutation({ retry: false });
  const [snapshot, setSnapshot] = useState<MMarketSellerSnapshot>();
  const [expired, setExpired] = useState(false);
  const result = comparison.data ?? query.data;
  const checked = !!snapshot && comparison.data?.coverage.status === "matched" && !expired;
  const coverage = result?.coverage;
  const previous = useMemo(
    () => new Map(coverage?.pairs.map((p) => [JSON.stringify([p.sku, p.branch_id]), p])),
    [coverage],
  );
  const reset = () => {
    comparison.reset();
    setSnapshot(undefined);
    setAccepted("");
    setSearch("");
    setExpired(false);
  };
  const compare = async (next: MMarketSellerSnapshot) => {
    setAccepted("");
    setSearch("");
    setExpired(false);
    setSnapshot(undefined);
    try {
      await comparison.mutateAsync({ storeId, snapshot: next });
      setSnapshot(next);
    } catch {
      /* The inline error keeps the file available for retry. */
    }
  };
  useEffect(() => {
    if (!snapshot) return;
    const handle = setTimeout(
      () => {
        setExpired(true);
        setAccepted("");
      },
      Math.max(0, Date.parse(snapshot.capturedAt) + MMARKET_SELLER_MAX_AGE_MS - Date.now()),
    );
    return () => clearTimeout(handle);
  }, [snapshot]);
  const send = trpc.mMarket.exportNow.useMutation({ retry: false });
  const ready = trpc.mMarket.exportReadyNow.useMutation({ retry: false });
  const submitting = send.isLoading || ready.isLoading;
  const allowed =
    checked && !comparison.isLoading && result?.canExportReady && !result.cooldown.active;
  const filtered =
    result?.listings.filter((item) =>
      (item.name + " " + item.sku).toLowerCase().includes(search.toLowerCase().trim()),
    ) ?? [];
  const renderItem = (item: (typeof filtered)[number]) => (
    <div key={item.sku} className="space-y-1 py-2">
      <div className="flex justify-between gap-3 font-medium">
        <span className="min-w-0 break-words">{item.name}</span>
        <span className="shrink-0">{formatKgsMoney(item.price, locale, null)}</span>
      </div>
      <p className="text-xs text-muted-foreground">{item.sku}</p>
      <dl className="space-y-1 pt-2">
        {item.stock.map((line) => {
          const prior = previous.get(JSON.stringify([item.sku, line.branch_id]));
          return (
            <div
              key={line.branch_id}
              className="flex flex-wrap items-baseline justify-between gap-x-3"
            >
              <dt className="min-w-0 break-words">
                {result?.branches.find((b) => b.branchId === line.branch_id)?.name}{" "}
                <span className="text-xs text-muted-foreground">
                  · {line.branch_id}
                  {prior ? " · " + s(prior.status) : ""}
                </span>
              </dt>
              <dd className="font-medium tabular-nums">
                {prior?.previousQuantity != null && prior.previousQuantity !== line.quantity ? (
                  <span className="text-muted-foreground">{prior.previousQuantity} → </span>
                ) : null}
                {line.quantity}
              </dd>
              {prior?.previousPrice != null && prior.previousPrice !== item.price ? (
                <dd className="w-full text-right text-sm tabular-nums">
                  {formatKgsMoney(prior.previousPrice, locale, null)} →{" "}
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
          ) : query.isFetching || !result ? (
            <Spinner />
          ) : (
            <>
              <p className="font-medium tabular-nums">
                {s("summary", {
                  items: result.listings.length,
                  pairs: result.listings.reduce((n, row) => n + row.stock.length, 0),
                })}
              </p>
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
              {result.failedProducts.length ? (
                <details>
                  <summary className="cursor-pointer">
                    {c("skipped", { count: result.failedProducts.length })}
                  </summary>
                  {result.failedProducts.map((p) => (
                    <p key={p.productId} className="break-words py-1">
                      {p.sku} · {p.name} ·{" "}
                      {p.issues
                        .map((code) => (issues.has(code) ? issues(code) : s("check")))
                        .join(" · ")}
                    </p>
                  ))}
                </details>
              ) : null}
              {coverage && coverage.status !== "matched" && coverage.status !== "required" ? (
                <p role="alert" className="text-destructive">
                  {s(coverage.status)}
                </p>
              ) : null}
              {coverage?.omitted.length ? (
                <details open>
                  <summary className="cursor-pointer font-medium">
                    {s("missing", { count: coverage.omitted.length })}
                  </summary>
                  <div className="max-h-40 overflow-y-auto py-2">
                    {coverage.omitted.map(({ sku, branch_id }) => (
                      <p className="break-words" key={JSON.stringify([sku, branch_id])}>
                        {sku} · {result.branches.find((b) => b.branchId === branch_id)?.name} · ID{" "}
                        {branch_id}
                      </p>
                    ))}
                  </div>
                </details>
              ) : null}
              {expired ? (
                <p role="alert" className="text-destructive">
                  {s("stale")}
                </p>
              ) : null}
              {comparison.isError ? (
                <p role="alert" className="text-destructive">
                  {translateError(errors, comparison.error)}
                </p>
              ) : null}
              {result.listings.length === 0 || result.omitted ? (
                <p role="alert">{t("disabledFailed")}</p>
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
                  {result.listings.length > 10 ? (
                    <Input
                      value={search}
                      placeholder={d("search")}
                      aria-label={d("search")}
                      onChange={(e) => {
                        setAccepted("");
                        setSearch(e.target.value);
                      }}
                    />
                  ) : null}
                  {result.listings.length > 10 ? (
                    <ResponsiveDataList
                      items={filtered}
                      getKey={(item) => item.sku}
                      compactPagination
                      scrollToTopOnPageChange
                      defaultPageSize={10}
                      key={search}
                      renderMobile={renderItem}
                      renderDesktop={(items) => (
                        <div className="divide-y divide-border">{items.map(renderItem)}</div>
                      )}
                      empty={<p>{d("empty")}</p>}
                    />
                  ) : (
                    <div className="divide-y divide-border">{filtered.map(renderItem)}</div>
                  )}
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
          {result?.cooldown.active ? (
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
              {c("send", { count: result?.listings.length ?? 0 })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
