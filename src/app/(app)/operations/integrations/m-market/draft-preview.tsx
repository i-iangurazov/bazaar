"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { BackIcon, ChevronRightIcon, EditIcon } from "@/components/icons";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { trpc } from "@/lib/trpc";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { CatalogProgress, projectionInterval, projectionState } from "./catalog-progress";
import type { MarketRow as Row } from "@/lib/mMarketBranches";

type Reason = Row["reasons"][number];

export function useCatalogReason() {
  const t = useTranslations("mMarketDrafts");
  const p = useTranslations("mMarketPreparation");
  const reason = (key: Reason) => {
    switch (key) {
      case "unavailable":
        return t("channel.unavailable");
      case "quantity":
      case "incomplete":
      case "busy":
        return t(`preview.${key}`);
      case "absent":
      case "photoCheck":
      case "categoryCheck":
      case "templateCheck":
      case "stale":
        return t(key);
      case "manufacturer":
        return t("preview.missingMaker");
      default:
        return p(`issues.${key}`, { count: 1 });
    }
  };
  return reason;
}
export function DraftPreview({
  open: visibleDialog,
  snapshotId,
  close,
  edit,
}: {
  open: boolean;
  snapshotId?: string;
  close: () => void;
  edit: (row: Row) => void;
}) {
  const t = useTranslations("mMarketDrafts");
  const p = useTranslations("mMarketPreparation");
  const [branch, setBranch] = useState<string>();
  const [filter, setFilter] = useState<"all" | "pass" | Reason>("all");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [expired, setExpired] = useState<string>();
  const search = useDebouncedValue(term.trim(), 220);
  const waiting = search !== term.trim();
  const issue = filter === "all" || filter === "pass" ? undefined : filter;
  const pinned = snapshotId === expired ? undefined : snapshotId;
  const query = trpc.mMarket.drafts.catalogPage.useQuery(
    {
      page,
      pageSize,
      snapshotId: pinned,
      status: filter === "pass" ? "ready" : "all",
      storeId: branch === "*" ? undefined : branch,
      reason: issue,
      search: search || undefined,
      availableOnly: true,
    },
    {
      enabled: visibleDialog && !waiting,
      retry: false,
      cacheTime: 60_000,
      staleTime: pinned ? 20_000 : 0,
      refetchOnWindowFocus: false,
      refetchInterval: (report, request) =>
        request.state.status === "error" ? false : projectionInterval(report),
      refetchIntervalInBackground: false,
      keepPreviousData: true,
    },
  );
  const report = query.data;
  const projection = projectionState(report);
  const pending = query.isFetching || query.isPreviousData || waiting;
  const selected = report?.stores.find((s) => s.id === branch);
  const reason = useCatalogReason();
  // The preparation view drops an unavailable reason. Here a selected filter
  // remains visible at zero until the operator explicitly changes it.
  const missing = !!issue && !report?.reasonCounts[issue];
  const visible = missing ? [] : (report?.rows ?? []);
  const total = missing ? 0 : (report?.total ?? 0);
  const empty = <p className="py-4 text-sm text-muted-foreground">{t("empty")}</p>;
  const render = (row: Row) => (
    <div className="flex items-center gap-2 py-3 text-sm" key={row.productId}>
      <div className="grid min-w-0 flex-1 gap-1 break-words sm:grid-cols-2 sm:items-center sm:gap-4">
        <div className="font-medium">
          {row.name}
          <span className="block text-xs font-normal text-muted-foreground">{row.sku}</span>
        </div>
        <span className={row.reasons.length ? "text-muted-foreground" : "text-primary"}>
          {row.reasons.length ? row.reasons.map(reason).join(" · ") : t("preview.pass")}
        </span>
      </div>
      {row.reasons.includes("absent") ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={t("edit", { sku: row.sku })}
          aria-label={t("edit", { sku: row.sku })}
          disabled={pending || projection === "REFRESHING"}
          onClick={() => edit(row)}
        >
          <EditIcon className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </div>
  );
  const open = (id: string | undefined) => {
    setPage(1);
    setTerm("");
    setFilter("all");
    setBranch(id);
  };
  const branchButton = (
    name: string,
    id: string,
    count: number,
    passed: number,
    branchId?: string,
  ) => (
    <div key={id}>
      <Button
        type="button"
        variant="ghost"
        className="h-auto w-full justify-start gap-3 whitespace-normal px-1 py-3 text-left text-foreground"
        onClick={() => open(id)}
      >
        <span className="min-w-0 flex-1 break-words text-foreground">
          {name}
          {branchId ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">{branchId}</span>
          ) : null}
        </span>
        <span
          className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-secondary sm:block"
          aria-hidden
        >
          <span
            className="block h-full rounded-full bg-primary"
            style={{ width: (count ? (passed * 100) / count : 0) + "%" }}
          />
        </span>
        <span className="text-right font-semibold tabular-nums text-foreground sm:w-20">
          {passed} <span className="font-normal text-muted-foreground">/ {count}</span>
        </span>
        <ChevronRightIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
      </Button>
    </div>
  );
  return (
    <Dialog
      open={visibleDialog}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent size={branch ? "lg" : "md"}>
        <DialogHeader>
          <DialogTitle>
            {selected?.name ??
              (branch
                ? report?.limited
                  ? t("preview.accessible")
                  : p("allBranches")
                : t("preview.title"))}
          </DialogTitle>
          <DialogDescription>{t("preview.note")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 py-4">
          {pending && !report ? (
            <div role="status" className="flex items-center gap-2 text-sm">
              <Spinner />
              {p("loading")}
            </div>
          ) : query.isError || !report ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              {t("loadError")}
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  if (pinned && query.error?.data?.code === "CONFLICT") setExpired(pinned);
                  else void query.refetch();
                }}
              >
                {t("retry")}
              </Button>
            </div>
          ) : projection === "BUILDING" || projection === "FAILED" ? (
            <CatalogProgress
              report={report}
              busy={query.isFetching}
              retry={() => void query.refetch()}
            />
          ) : (
            <>
              <CatalogProgress
                report={report}
                busy={query.isFetching}
                retry={() => void query.refetch()}
              />
              {report.limited ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("preview.limited")}
                </p>
              ) : null}
              {report.duplicate ? (
                <p role="alert" className="text-sm text-destructive">
                  {p("duplicateBranches")}
                </p>
              ) : null}
              {report.omitted ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("preview.omitted", { count: report.omitted })}
                </p>
              ) : null}
              {!report.stores.length ? (
                <p className="text-sm">{p("noBranches")}</p>
              ) : !branch ? (
                <>
                  <p className="text-sm font-medium">{t("preview.ratio")}</p>
                  <div className="divide-y divide-border">
                    {branchButton(
                      report.limited ? t("preview.accessible") : p("allBranches"),
                      "*",
                      report.searchedCount,
                      report.readyCount,
                    )}
                    {report.stores.map((s) =>
                      branchButton(s.name, s.id, s.count, s.passed, s.branchId),
                    )}
                  </div>
                </>
              ) : (
                <>
                  <Button type="button" size="sm" variant="ghost" onClick={() => open(undefined)}>
                    <BackIcon className="h-4 w-4" aria-hidden />
                    {t("preview.title")}
                  </Button>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      type="search"
                      aria-label={t("search")}
                      placeholder={t("search")}
                      value={term}
                      maxLength={200}
                      onChange={(e) => {
                        setTerm(e.target.value);
                        setPage(1);
                      }}
                    />
                    <Select
                      value={filter}
                      onValueChange={(key) => {
                        setPage(1);
                        setFilter(
                          key === "all" || key === "pass"
                            ? key
                            : (report.issues.find((entry) => entry === key) ?? "all"),
                        );
                      }}
                    >
                      <SelectTrigger aria-label={t("filter")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">
                          {t("all")} · {report.searchedCount}
                        </SelectItem>
                        <SelectItem value="pass">
                          {t("preview.pass")} · {report.readyCount}
                        </SelectItem>
                        {Array.from(new Set([...report.issues, ...(issue ? [issue] : [])])).map(
                          (key) => (
                            <SelectItem key={key} value={key}>
                              {reason(key)} · {report.reasonCounts[key] ?? 0}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  {pending ? <Spinner /> : null}
                  {total <= 10 ? (
                    visible.length ? (
                      <div className="divide-y divide-border">{visible.map(render)}</div>
                    ) : (
                      empty
                    )
                  ) : (
                    <ResponsiveDataList
                      items={visible}
                      page={page}
                      totalItems={total}
                      onPageChange={setPage}
                      onPageSizeChange={(size) => {
                        setPageSize(size);
                        setPage(1);
                      }}
                      getKey={(r) => r.productId}
                      compactPagination
                      scrollToTopOnPageChange="instant"
                      defaultPageSize={pageSize}
                      empty={empty}
                      renderDesktop={(items) =>
                        items.length ? (
                          <div className="divide-y divide-border">{items.map(render)}</div>
                        ) : (
                          empty
                        )
                      }
                      renderMobile={render}
                      mobileItemsClassName="divide-y divide-border"
                    />
                  )}
                </>
              )}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
